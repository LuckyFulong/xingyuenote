//! Native Windows GDI+ converter for legacy Office / scientific image formats
//! (`.emf`, `.wmf`, `.tiff` / `.tif`) into HiDPI lossless PNG so ChemDraw chemical
//! structures, Origin charts, and MestReNova NMR spectra display crisply in WebView2
//! and Android WebView.

/// Returns true if the given extension/MIME hint or magic bytes represent EMF, WMF, or TIFF.
pub fn needs_legacy_image_conversion(ext_or_mime: &str, bytes: &[u8]) -> bool {
    let lower = ext_or_mime.trim().trim_start_matches('.').to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "emf"
            | "wmf"
            | "tiff"
            | "tif"
            | "image/emf"
            | "image/x-emf"
            | "image/wmf"
            | "image/x-wmf"
            | "image/tiff"
            | "image/tif"
    ) {
        return true;
    }
    is_emf_magic(bytes) || is_wmf_magic(bytes) || is_tiff_magic(bytes)
}

fn is_emf_magic(bytes: &[u8]) -> bool {
    // EMR_HEADER (0x00000001) at offset 0 and " EMF" signature at offset 40
    bytes.len() >= 44 && bytes[0..4] == [0x01, 0x00, 0x00, 0x00] && &bytes[40..44] == b" EMF"
}

fn is_wmf_magic(bytes: &[u8]) -> bool {
    // Aldus Placeable Metafile key 0x9AC6CDD7 (little-endian)
    if bytes.len() >= 22 && bytes[0..4] == [0xD7, 0xCD, 0xC6, 0x9A] {
        return true;
    }
    // Standard WMF header: Type (1=memory, 2=disk), HeaderSize=9, Version=0x0300
    bytes.len() >= 18
        && (bytes[0..6] == [0x01, 0x00, 0x09, 0x00, 0x00, 0x03]
            || bytes[0..6] == [0x02, 0x00, 0x09, 0x00, 0x00, 0x03])
}

fn is_tiff_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 4
        && (bytes[0..4] == [0x49, 0x49, 0x2A, 0x00] || bytes[0..4] == [0x4D, 0x4D, 0x00, 0x2A])
}

/// Replaces a trailing `.emf` / `.wmf` / `.tif` / `.tiff` suffix with `.png`.
pub fn rename_legacy_image_filename_to_png(filename: &str) -> String {
    let lower = filename.to_ascii_lowercase();
    for suffix in [".emf", ".wmf", ".tiff", ".tif"] {
        if lower.ends_with(suffix) {
            let stem = &filename[..filename.len() - suffix.len()];
            return format!("{stem}.png");
        }
    }
    filename.to_string()
}

#[cfg(windows)]
mod win_impl {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use std::sync::OnceLock;

    const GMEM_MOVEABLE: u32 = 0x0002;
    const PIXEL_FORMAT_32BPP_ARGB: i32 = 0x0026_200A;
    const IMAGE_TYPE_METAFILE: i32 = 2;
    const SMOOTHING_MODE_HIGH_QUALITY: i32 = 4;
    const INTERPOLATION_MODE_HIGH_QUALITY_BICUBIC: i32 = 7;
    const PIXEL_OFFSET_MODE_HIGH_QUALITY: i32 = 4;
    const TEXT_RENDERING_HINT_ANTIALIAS_GRID_FIT: i32 = 3;
    const MAX_RASTER_EDGE: f32 = 2400.0;
    const METAFILE_HIDPI_SCALE: f32 = 2.5;
    const METAFILE_PADDING_PX: i32 = 6;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // Standard Windows GDI+ built-in PNG encoder CLSID: {557CF406-1A04-11D3-9A73-0000F81EF32E}
    const CLSID_PNG_ENCODER: Guid = Guid {
        data1: 0x557c_f406,
        data2: 0x1a04,
        data3: 0x11d3,
        data4: [0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e, 0xf3, 0x2e],
    };

    #[repr(C)]
    struct GdiplusStartupInput {
        gdiplus_version: u32,
        debug_event_callback: usize,
        suppress_background_thread: i32,
        suppress_external_codecs: i32,
    }

    #[repr(C)]
    struct IUnknownVtbl {
        query_interface: usize,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
        fn GlobalSize(hmem: *mut c_void) -> usize;
        fn GlobalFree(hmem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CreateStreamOnHGlobal(
            hglobal: *mut c_void,
            delete_on_release: i32,
            ppstm: *mut *mut c_void,
        ) -> i32;
        fn GetHGlobalFromStream(pstm: *mut c_void, phglobal: *mut *mut c_void) -> i32;
    }

    #[link(name = "gdiplus")]
    extern "system" {
        fn GdiplusStartup(
            token: *mut usize,
            input: *const GdiplusStartupInput,
            output: *mut c_void,
        ) -> i32;
        fn GdipLoadImageFromStream(stream: *mut c_void, image: *mut *mut c_void) -> i32;
        fn GdipDisposeImage(image: *mut c_void) -> i32;
        fn GdipGetImageDimension(image: *mut c_void, width: *mut f32, height: *mut f32) -> i32;
        fn GdipGetImageType(image: *mut c_void, image_type: *mut i32) -> i32;
        fn GdipCreateBitmapFromScan0(
            width: i32,
            height: i32,
            stride: i32,
            format: i32,
            scan0: *mut u8,
            bitmap: *mut *mut c_void,
        ) -> i32;
        fn GdipGetImageGraphicsContext(image: *mut c_void, graphics: *mut *mut c_void) -> i32;
        fn GdipDeleteGraphics(graphics: *mut c_void) -> i32;
        fn GdipGraphicsClear(graphics: *mut c_void, color: u32) -> i32;
        fn GdipSetSmoothingMode(graphics: *mut c_void, mode: i32) -> i32;
        fn GdipSetInterpolationMode(graphics: *mut c_void, mode: i32) -> i32;
        fn GdipSetPixelOffsetMode(graphics: *mut c_void, mode: i32) -> i32;
        fn GdipSetTextRenderingHint(graphics: *mut c_void, hint: i32) -> i32;
        fn GdipDrawImageRectI(
            graphics: *mut c_void,
            image: *mut c_void,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
        ) -> i32;
        fn GdipSaveImageToStream(
            image: *mut c_void,
            stream: *mut c_void,
            clsid_encoder: *const Guid,
            encoder_params: *const c_void,
        ) -> i32;
    }

    struct ComStreamGuard(*mut c_void);
    impl Drop for ComStreamGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtbl = *(self.0 as *const *const IUnknownVtbl);
                    ((*vtbl).release)(self.0);
                }
            }
        }
    }

    struct GdipImageGuard(*mut c_void);
    impl Drop for GdipImageGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = GdipDisposeImage(self.0);
                }
            }
        }
    }

    struct GdipGraphicsGuard(*mut c_void);
    impl Drop for GdipGraphicsGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = GdipDeleteGraphics(self.0);
                }
            }
        }
    }

    fn ensure_gdiplus_started() -> bool {
        static TOKEN: OnceLock<Option<usize>> = OnceLock::new();
        TOKEN
            .get_or_init(|| {
                let mut token: usize = 0;
                let input = GdiplusStartupInput {
                    gdiplus_version: 1,
                    debug_event_callback: 0,
                    suppress_background_thread: 0,
                    suppress_external_codecs: 0,
                };
                let status = unsafe { GdiplusStartup(&mut token, &input, null_mut()) };
                if status == 0 && token != 0 {
                    Some(token)
                } else {
                    None
                }
            })
            .is_some()
    }

    fn create_stream_from_bytes(bytes: &[u8]) -> Option<ComStreamGuard> {
        unsafe {
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if hmem.is_null() {
                return None;
            }
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                GlobalFree(hmem);
                return None;
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
            GlobalUnlock(hmem);

            let mut stream: *mut c_void = null_mut();
            let hr = CreateStreamOnHGlobal(hmem, 1, &mut stream);
            if hr != 0 || stream.is_null() {
                GlobalFree(hmem);
                return None;
            }
            Some(ComStreamGuard(stream))
        }
    }

    fn create_empty_stream() -> Option<ComStreamGuard> {
        unsafe {
            let mut stream: *mut c_void = null_mut();
            let hr = CreateStreamOnHGlobal(null_mut(), 1, &mut stream);
            if hr != 0 || stream.is_null() {
                return None;
            }
            Some(ComStreamGuard(stream))
        }
    }

    fn read_stream_bytes(stream: &ComStreamGuard) -> Option<Vec<u8>> {
        unsafe {
            let mut hmem: *mut c_void = null_mut();
            if GetHGlobalFromStream(stream.0, &mut hmem) != 0 || hmem.is_null() {
                return None;
            }
            let size = GlobalSize(hmem);
            if size == 0 {
                return None;
            }
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                return None;
            }
            let slice = std::slice::from_raw_parts(ptr as *const u8, size);
            let out = slice.to_vec();
            GlobalUnlock(hmem);
            Some(out)
        }
    }

    pub fn convert_to_png(bytes: &[u8]) -> Option<Vec<u8>> {
        if bytes.is_empty() || !ensure_gdiplus_started() {
            return None;
        }
        let in_stream = create_stream_from_bytes(bytes)?;
        let mut raw_img: *mut c_void = null_mut();
        let status = unsafe { GdipLoadImageFromStream(in_stream.0, &mut raw_img) };
        if status != 0 || raw_img.is_null() {
            return None;
        }
        let img = GdipImageGuard(raw_img);

        let mut width: f32 = 0.0;
        let mut height: f32 = 0.0;
        if unsafe { GdipGetImageDimension(img.0, &mut width, &mut height) } != 0
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.0
            || height <= 0.0
        {
            return None;
        }

        let mut img_type: i32 = 0;
        let _ = unsafe { GdipGetImageType(img.0, &mut img_type) };

        let out_stream = create_empty_stream()?;

        if img_type == IMAGE_TYPE_METAFILE {
            // Vector EMF/WMF: render onto a crisp white HiDPI ARGB canvas so black ChemDraw bonds
            // and Origin/NMR labels remain razor-sharp in both light and dark themes.
            // Preserve exact aspect ratio even when source metafile exceeds MAX_RASTER_EDGE (e.g. 600 DPI).
            let max_content = (MAX_RASTER_EDGE - (METAFILE_PADDING_PX * 2) as f32).max(1.0);
            let max_src = width.max(height);
            let scale = (max_content / max_src).min(METAFILE_HIDPI_SCALE);
            let draw_w = (width * scale).round().clamp(1.0, max_content) as i32;
            let draw_h = (height * scale).round().clamp(1.0, max_content) as i32;
            let out_w = draw_w + METAFILE_PADDING_PX * 2;
            let out_h = draw_h + METAFILE_PADDING_PX * 2;

            let mut raw_bmp: *mut c_void = null_mut();
            if unsafe {
                GdipCreateBitmapFromScan0(
                    out_w,
                    out_h,
                    0,
                    PIXEL_FORMAT_32BPP_ARGB,
                    null_mut(),
                    &mut raw_bmp,
                )
            } != 0
                || raw_bmp.is_null()
            {
                return None;
            }
            let bmp = GdipImageGuard(raw_bmp);

            let mut raw_gfx: *mut c_void = null_mut();
            if unsafe { GdipGetImageGraphicsContext(bmp.0, &mut raw_gfx) } != 0 || raw_gfx.is_null() {
                return None;
            }
            let gfx = GdipGraphicsGuard(raw_gfx);

            unsafe {
                let _ = GdipGraphicsClear(gfx.0, 0xFFFF_FFFF);
                let _ = GdipSetSmoothingMode(gfx.0, SMOOTHING_MODE_HIGH_QUALITY);
                let _ = GdipSetInterpolationMode(gfx.0, INTERPOLATION_MODE_HIGH_QUALITY_BICUBIC);
                let _ = GdipSetPixelOffsetMode(gfx.0, PIXEL_OFFSET_MODE_HIGH_QUALITY);
                let _ = GdipSetTextRenderingHint(gfx.0, TEXT_RENDERING_HINT_ANTIALIAS_GRID_FIT);
                if GdipDrawImageRectI(gfx.0, img.0, METAFILE_PADDING_PX, METAFILE_PADDING_PX, draw_w, draw_h) != 0 {
                    return None;
                }
            }
            drop(gfx);

            if unsafe { GdipSaveImageToStream(bmp.0, out_stream.0, &CLSID_PNG_ENCODER, null()) } != 0 {
                return None;
            }
        } else {
            // Raster TIFF/BMP: preserve exact native resolution when saving to lossless PNG.
            if unsafe { GdipSaveImageToStream(img.0, out_stream.0, &CLSID_PNG_ENCODER, null()) } != 0 {
                return None;
            }
        }

        let png_bytes = read_stream_bytes(&out_stream)?;
        // Validate PNG signature
        if png_bytes.len() < 24 || png_bytes[0..8] != [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
            return None;
        }
        Some(png_bytes)
    }
}

/// Converts EMF, WMF, or TIFF bytes into lossless HiDPI PNG on Windows using built-in GDI+.
/// Returns `None` on non-Windows platforms or if the input is corrupt/unsupported.
pub fn convert_legacy_image_to_png(bytes: &[u8]) -> Option<Vec<u8>> {
    #[cfg(windows)]
    {
        win_impl::convert_to_png(bytes)
    }
    #[cfg(not(windows))]
    {
        let _ = bytes;
        None
    }
}

/// Tauri command allowing the frontend (`createAsset`) to transparently convert `.emf`, `.wmf`,
/// or `.tif/.tiff` files (e.g. from Word `.docx` imports, Obsidian folders, or direct drag-and-drop)
/// into HiDPI lossless PNG on Windows.
#[tauri::command]
pub async fn convert_legacy_image_to_png_cmd(
    data_base64: String,
    name_hint: Option<String>,
) -> Result<Option<String>, String> {
    const MAX_INPUT_BYTES: usize = 50 * 1024 * 1024;
    let raw = crate::vault::base64_decode(&data_base64)?;
    if raw.is_empty() || raw.len() > MAX_INPUT_BYTES {
        return Ok(None);
    }
    let hint = name_hint.unwrap_or_default();
    if !needs_legacy_image_conversion(&hint, &raw) {
        return Ok(None);
    }
    let png = tauri::async_runtime::spawn_blocking(move || convert_legacy_image_to_png(&raw))
        .await
        .map_err(|e| format!("图片转码任务异常：{e}"))?;
    Ok(png.map(|bytes| crate::vault::base64_encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_legacy_formats_by_extension_mime_and_magic() {
        assert!(needs_legacy_image_conversion("emf", b""));
        assert!(needs_legacy_image_conversion("image/x-emf", b""));
        assert!(needs_legacy_image_conversion("tif", b""));
        assert!(!needs_legacy_image_conversion("png", b"\x89PNG\r\n\x1a\n"));

        let mut fake_emf = vec![0u8; 48];
        fake_emf[0..4].copy_from_slice(&[0x01, 0x00, 0x00, 0x00]);
        fake_emf[40..44].copy_from_slice(b" EMF");
        assert!(needs_legacy_image_conversion("application/octet-stream", &fake_emf));

        assert_eq!(rename_legacy_image_filename_to_png("未命名图片.emf"), "未命名图片.png");
        assert_eq!(rename_legacy_image_filename_to_png("spectrum.TIFF"), "spectrum.png");
        assert_eq!(rename_legacy_image_filename_to_png("photo.jpg"), "photo.jpg");
    }

    #[cfg(windows)]
    #[test]
    fn converts_real_windows_emf_metafile_to_hidpi_png() {
        use std::ptr::null;
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::Graphics::Gdi::{
            CloseEnhMetaFile, CreateEnhMetaFileW, DeleteEnhMetaFile, GetEnhMetaFileBits,
            LineTo, MoveToEx, Rectangle,
        };

        // Synthesize a real Windows EMF (e.g. a chemical diagram frame + bond line)
        let frame = RECT {
            left: 0,
            top: 0,
            right: 4000, // 40mm in 0.01mm HIMETRIC units (~151px at 96dpi)
            bottom: 2000,
        };
        let emf_bytes = unsafe {
            let hdc = CreateEnhMetaFileW(std::ptr::null_mut(), null(), &frame, null());
            assert!(!hdc.is_null(), "CreateEnhMetaFileW failed");
            Rectangle(hdc, 10, 10, 140, 65);
            MoveToEx(hdc, 15, 15, std::ptr::null_mut());
            LineTo(hdc, 135, 60);
            let hemf = CloseEnhMetaFile(hdc);
            assert!(!hemf.is_null(), "CloseEnhMetaFile failed");
            let len = GetEnhMetaFileBits(hemf, 0, std::ptr::null_mut());
            assert!(len > 44, "Unexpected EMF length {len}");
            let mut buf = vec![0u8; len as usize];
            let copied = GetEnhMetaFileBits(hemf, len, buf.as_mut_ptr());
            DeleteEnhMetaFile(hemf);
            assert_eq!(copied, len);
            buf
        };

        assert!(needs_legacy_image_conversion("bin", &emf_bytes));
        let png = convert_legacy_image_to_png(&emf_bytes).expect("GDI+ EMF -> PNG conversion should succeed");
        assert_eq!(&png[0..8], &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        let png_w = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
        let png_h = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
        assert!(png_w >= 100 && png_h >= 50, "Expected crisp HiDPI PNG dimensions, got {png_w}x{png_h}");
        // Verify aspect ratio of our 2:1 EMF frame (4000x2000) is preserved accurately
        let ratio = (png_w as f64) / (png_h as f64);
        assert!((ratio - 2.0).abs() < 0.15, "Expected ~2:1 aspect ratio, got {ratio:.2} ({png_w}x{png_h})");
    }
}
