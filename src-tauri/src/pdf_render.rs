use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_PDF_BYTES: usize = 32 * 1024 * 1024;
const MAX_PAGES_PER_BATCH: u32 = 30;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedPdfPage {
    pub page_number: u32,
    pub width: u32,
    pub height: u32,
    pub png_base64: String,
}

fn decode_base64_pdf(input: &str) -> Result<Vec<u8>, String> {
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
            _ => return Err("PDF Base64 数据格式无效".to_string()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
            if out.len() > MAX_PDF_BYTES {
                return Err("PDF 文件超过 32MB 大小限制，暂不支持直接展开".to_string());
            }
        }
    }

    if out.len() < 5 || &out[..5] != b"%PDF-" {
        return Err("文件内容不是有效的 PDF 文档".to_string());
    }
    Ok(out)
}

#[cfg(target_os = "windows")]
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

fn make_temp_work_dir(prefix: &str) -> Result<PathBuf, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("xingyuenote_{}_{}_{}", prefix, std::process::id(), stamp));
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时工作目录失败: {}", e))?;
    Ok(dir)
}

fn read_png_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() >= 24 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return (w, h);
        }
    }
    (1080, 1528)
}

#[cfg(target_os = "windows")]
fn extract_powershell_error(stdout: &str, stderr: &str) -> Option<String> {
    if let Some(msg) = stdout.trim().strip_prefix("ERR:") {
        let trimmed = msg.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let raw = stderr.trim();
    if raw.is_empty() {
        return None;
    }
    // Strip #< CLIXML envelope and XML tags to surface the real PowerShell error text
    let mut plain = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                plain.push(' ');
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let cleaned = plain
        .replace("#", "")
        .replace("CLIXML", "")
        .replace("_x000D__x000A_", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .replace("&quot;", "\"");
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(240).collect())
    }
}

#[cfg(target_os = "windows")]
fn run_windows_pdf_page_count(pdf_path: &Path) -> Result<u32, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $pdfPath = $env:MYNOTE_PDF_PATH
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await-WinRT($op, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    $task.Wait() | Out-Null
    return $task.Result
  }

  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdfPath)) ([Windows.Storage.StorageFile])
  $doc = Await-WinRT ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  [Console]::Out.Write([string]$doc.PageCount)
} catch {
  [Console]::Out.Write("ERR:" + $_.Exception.Message)
  exit 1
}
"#;

    let encoded = encode_powershell_utf16le_base64(script);
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-OutputFormat", "Text", "-EncodedCommand", &encoded])
        .env("MYNOTE_PDF_PATH", pdf_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 Windows PDF 渲染组件失败: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if let Some(msg) = extract_powershell_error(&stdout, &stderr) {
            return Err(format!("读取 PDF 页数失败: {}", msg));
        }
        return Err("无法读取 PDF 页数（可能已加密或文件损坏）".to_string());
    }

    stdout
        .parse::<u32>()
        .map_err(|_| format!("解析 PDF 页数失败: {}", stdout))
}

#[cfg(target_os = "windows")]
fn run_windows_pdf_render(
    pdf_path: &Path,
    out_dir: &Path,
    start_page: u32,
    end_page: u32,
    max_width: u32,
) -> Result<Vec<RenderedPdfPage>, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $pdfPath = $env:MYNOTE_PDF_PATH
  $outDir = $env:MYNOTE_PDF_OUT_DIR
  $startPage = [int]$env:MYNOTE_PDF_START
  $endPage = [int]$env:MYNOTE_PDF_END
  $destWidth = [uint32]$env:MYNOTE_PDF_WIDTH

  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and (-not $_.IsGenericMethod) -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
  })[0]

  function Await-WinRT($op, $resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    $task.Wait() | Out-Null
    return $task.Result
  }
  function Await-WinRTAction($op) {
    $task = $asTaskAction.Invoke($null, @($op))
    $task.Wait() | Out-Null
  }

  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdfPath)) ([Windows.Storage.StorageFile])
  $doc = Await-WinRT ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  $total = [int]$doc.PageCount
  if ($startPage -lt 1) { $startPage = 1 }
  if ($endPage -gt $total) { $endPage = $total }
  if ($startPage -gt $endPage) { throw '指定的页码范围超出 PDF 总页数' }

  $folder = Await-WinRT ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($outDir)) ([Windows.Storage.StorageFolder])

  for ($p = $startPage; $p -le $endPage; $p++) {
    $page = $doc.GetPage([uint32]($p - 1))
    $outStream = $null
    try {
      $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      $opts.DestinationWidth = $destWidth
      $outFile = Await-WinRT ($folder.CreateFileAsync(("page_{0}.png" -f $p), [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
      $outStream = Await-WinRT ($outFile.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
      Await-WinRTAction ($page.RenderToStreamAsync($outStream, $opts))
    } finally {
      if ($outStream) { $outStream.Dispose() }
      if ($page) { $page.Dispose() }
    }
  }
  [Console]::Out.Write(("{0}:{1}" -f $startPage, $endPage))
} catch {
  [Console]::Out.Write("ERR:" + $_.Exception.Message)
  exit 1
}
"#;

    let encoded = encode_powershell_utf16le_base64(script);
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-OutputFormat", "Text", "-EncodedCommand", &encoded])
        .env("MYNOTE_PDF_PATH", pdf_path)
        .env("MYNOTE_PDF_OUT_DIR", out_dir)
        .env("MYNOTE_PDF_START", start_page.to_string())
        .env("MYNOTE_PDF_END", end_page.to_string())
        .env("MYNOTE_PDF_WIDTH", max_width.to_string())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 Windows PDF 渲染组件失败: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if let Some(msg) = extract_powershell_error(&stdout, &stderr) {
            return Err(format!("PDF 渲染失败: {}", msg));
        }
        return Err("PDF 页面渲染失败（请确认文件未加密且未损坏）".to_string());
    }
    let (actual_start, actual_end) = stdout
        .split_once(':')
        .and_then(|(s, e)| Some((s.parse::<u32>().ok()?, e.parse::<u32>().ok()?)))
        .unwrap_or((start_page, end_page));

    let mut pages = Vec::new();
    for p in actual_start..=actual_end {
        let png_path = out_dir.join(format!("page_{}.png", p));
        if !png_path.exists() {
            continue;
        }
        let bytes = fs::read(&png_path).map_err(|e| format!("读取第 {} 页渲染图失败: {}", p, e))?;
        let (width, height) = read_png_dimensions(&bytes);
        pages.push(RenderedPdfPage {
            page_number: p,
            width,
            height,
            png_base64: crate::vault::base64_encode(&bytes),
        });
    }

    if pages.is_empty() {
        return Err("未能渲染出任何 PDF 页面".to_string());
    }
    Ok(pages)
}

#[tauri::command]
pub async fn pdf_get_page_count(base64_pdf: String) -> Result<u32, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let bytes = decode_base64_pdf(&base64_pdf)?;
            let work_dir = make_temp_work_dir("pdf_cnt")?;
            let pdf_path = work_dir.join("input.pdf");
            fs::write(&pdf_path, &bytes).map_err(|e| format!("写入临时 PDF 失败: {}", e))?;
            let result = run_windows_pdf_page_count(&pdf_path);
            let _ = fs::remove_dir_all(&work_dir);
            result
        })
        .await
        .map_err(|e| format!("PDF 页数读取任务异常: {}", e))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = base64_pdf;
        Err("当前平台暂不支持本地 PDF 展开，请在 Windows 桌面端使用".to_string())
    }
}

#[tauri::command]
pub async fn pdf_render_pages(
    base64_pdf: String,
    start_page: u32,
    end_page: u32,
    max_width: Option<u32>,
) -> Result<Vec<RenderedPdfPage>, String> {
    if start_page == 0 || end_page < start_page {
        return Err("页码范围无效，起始页必须大于 0 且不大于结束页".to_string());
    }
    if end_page - start_page + 1 > MAX_PAGES_PER_BATCH {
        return Err(format!("单次最多展开 {} 页，请分段选择页码范围", MAX_PAGES_PER_BATCH));
    }
    let width = max_width.unwrap_or(1080).clamp(600, 2000);

    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let bytes = decode_base64_pdf(&base64_pdf)?;
            let work_dir = make_temp_work_dir("pdf_rnd")?;
            let pdf_path = work_dir.join("input.pdf");
            let out_dir = work_dir.join("pages");
            fs::create_dir_all(&out_dir).map_err(|e| format!("创建输出目录失败: {}", e))?;
            fs::write(&pdf_path, &bytes).map_err(|e| format!("写入临时 PDF 失败: {}", e))?;
            let result = run_windows_pdf_render(&pdf_path, &out_dir, start_page, end_page, width);
            let _ = fs::remove_dir_all(&work_dir);
            result
        })
        .await
        .map_err(|e| format!("PDF 渲染任务异常: {}", e))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (base64_pdf, width);
        Err("当前平台暂不支持本地 PDF 展开，请在 Windows 桌面端使用".to_string())
    }
}
