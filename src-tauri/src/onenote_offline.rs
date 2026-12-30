use onenote_parser::contents::{
    Content, EmbeddedFile, FileDataStatus, Image, Ink, InkStroke, MathInlineObject,
    MathObjectType, NoteTag, Outline, OutlineElement, OutlineItem, ParagraphStyling, RichText,
    Table,
};
use onenote_parser::page::{Page, PageContent};
use onenote_parser::property::common::{Color, ColorRef};
use onenote_parser::property::note_tag::NoteTagShape;
use onenote_parser::property::rich_text::ParagraphAlignment;
use onenote_parser::section::{Section, SectionEntry};
use onenote_parser::Parser;
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use typed_path::TypedPath;

const MAX_IMAGE_BYTES: usize = 50 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;
const MAX_ONE_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ONEPKG_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ONEPKG_EXTRACT_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const HALF_INCH_TO_PX: f64 = 48.0;

#[derive(Default)]
struct PageSkippedImages {
    empty: usize,
    missing: usize,
    invalid: usize,
}

thread_local! {
    static PARSE_WARNINGS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
    static CURRENT_PARSE_LOCATION: std::cell::RefCell<String> = const { std::cell::RefCell::new(String::new()) };
    static CURRENT_PAGE_SKIPPED_IMAGES: std::cell::RefCell<PageSkippedImages> = const {
        std::cell::RefCell::new(PageSkippedImages { empty: 0, missing: 0, invalid: 0 })
    };
}

fn push_parse_warning(msg: String) {
    PARSE_WARNINGS.with(|w| w.borrow_mut().push(msg));
}

fn drain_parse_warnings() -> Vec<String> {
    PARSE_WARNINGS.with(|w| std::mem::take(&mut *w.borrow_mut()))
}

fn set_parse_location(loc: String) {
    CURRENT_PARSE_LOCATION.with(|c| *c.borrow_mut() = loc);
}

fn current_parse_location_suffix() -> String {
    CURRENT_PARSE_LOCATION.with(|c| {
        let s = c.borrow();
        if s.is_empty() {
            String::new()
        } else {
            format!("（{}）", s.as_str())
        }
    })
}

fn reset_page_skipped_images() {
    CURRENT_PAGE_SKIPPED_IMAGES.with(|c| *c.borrow_mut() = PageSkippedImages::default());
}

fn record_page_skipped_image(status: FileDataStatus) {
    CURRENT_PAGE_SKIPPED_IMAGES.with(|c| {
        let mut s = c.borrow_mut();
        match status {
            FileDataStatus::Missing => s.missing += 1,
            FileDataStatus::Invalid => s.invalid += 1,
            _ => s.empty += 1,
        }
    });
}

fn flush_page_skipped_images_warning() {
    let counts = CURRENT_PAGE_SKIPPED_IMAGES.with(|c| std::mem::take(&mut *c.borrow_mut()));
    let total = counts.empty + counts.missing + counts.invalid;
    if total == 0 {
        return;
    }
    let mut parts = Vec::new();
    if counts.missing > 0 {
        parts.push(format!("{} 张未同步到本地的云端占位图", counts.missing));
    }
    if counts.empty > 0 {
        parts.push(format!("{} 张 0 字节空占位图", counts.empty));
    }
    if counts.invalid > 0 {
        parts.push(format!("{} 张源文件损坏图片", counts.invalid));
    }
    let loc = CURRENT_PARSE_LOCATION.with(|c| c.borrow().clone());
    if loc.is_empty() {
        push_parse_warning(format!("已跳过 {}（OneNote 源文件中无有效图片数据）", parts.join("、")));
    } else {
        push_parse_warning(format!("{loc}：已跳过 {}", parts.join("、")));
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteSectionStub {
    pub name: String,
    pub file_path: String,
    pub size_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteScanManifest {
    pub source_name: String,
    pub sections: Vec<OfflineOneNoteSectionStub>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteSectionParseResult {
    pub section: Option<OfflineOneNoteSection>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteImage {
    pub token: String,
    pub filename: String,
    pub mime: String,
    pub data_base64: String,
    pub staged_sha256: Option<String>,
    pub staged_ext: Option<String>,
    pub size: usize,
    pub width: Option<u32>,
    pub alt: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteAttachment {
    pub token: Option<String>,
    pub filename: String,
    pub mime: String,
    pub data_base64: String,
    pub staged_sha256: Option<String>,
    pub staged_ext: Option<String>,
    pub size: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteBlock {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub html: String,
    pub images: Vec<OfflineOneNoteImage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNotePage {
    pub title: String,
    pub level: u8,
    pub created_at: Option<i64>,
    pub blocks: Vec<OfflineOneNoteBlock>,
    pub attachments: Vec<OfflineOneNoteAttachment>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteSection {
    pub name: String,
    pub page_count: usize,
    pub pages: Vec<OfflineOneNotePage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineOneNoteResult {
    pub source_name: String,
    pub sections: Vec<OfflineOneNoteSection>,
    pub warnings: Vec<String>,
}

fn escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn escape_html_with_breaks(raw: &str) -> String {
    escape_html(raw)
        .replace("\r\n", "<br>")
        .replace('\n', "<br>")
        .replace('\r', "<br>")
        .replace('\u{000b}', "<br>")
}

fn rgba_to_hex(color: Option<Color>) -> Option<String> {
    let c = color?;
    if c.alpha() == 0 {
        return None;
    }
    let hex = format!("#{:02x}{:02x}{:02x}", c.r(), c.g(), c.b());
    if hex == "#ffffff" {
        None
    } else {
        Some(hex)
    }
}

fn sanitize_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn guess_image_mime(ext: &str) -> &'static str {
    match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "tiff" | "tif" => "image/tiff",
        _ => "image/png",
    }
}

fn guess_file_mime(filename: &str) -> &'static str {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "txt" | "md" => "text/plain",
        "csv" => "text/csv",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

enum ReadBoundedError {
    Empty,
    TooLarge,
    Io(String),
}

fn read_bounded(mut reader: Box<dyn Read>, max_bytes: usize) -> Result<Vec<u8>, ReadBoundedError> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() + n > max_bytes {
                    return Err(ReadBoundedError::TooLarge);
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            Err(e) => return Err(ReadBoundedError::Io(e.to_string())),
        }
    }
    if buf.is_empty() {
        Err(ReadBoundedError::Empty)
    } else {
        Ok(buf)
    }
}

fn color_to_hex(color: Option<ColorRef>) -> Option<String> {
    match color {
        Some(ColorRef::Manual { r, g, b }) => Some(format!("#{r:02x}{g:02x}{b:02x}")),
        _ => None,
    }
}

fn apply_inline_style(text_html: &str, style: &ParagraphStyling) -> String {
    if text_html.is_empty() {
        return String::new();
    }
    let mut css = Vec::new();
    if let Some(hex) = color_to_hex(style.font_color()) {
        // Ignore pure default black so dark mode stays readable.
        if hex != "#000000" {
            css.push(format!("color:{hex}"));
        }
    }
    if let Some(hex) = color_to_hex(style.highlight()) {
        if hex != "#ffffff" {
            css.push(format!("background-color:{hex}"));
        }
    }
    if let Some(half_pt) = style.font_size() {
        let pt = f64::from(half_pt) / 2.0;
        let px = (pt * 4.0 / 3.0).round();
        if (10.0..=72.0).contains(&px) && (px - 15.0).abs() > 1.5 {
            css.push(format!("font-size:{px:.0}px"));
        }
    }

    let mut out = if css.is_empty() {
        text_html.to_string()
    } else {
        format!("<span style=\"{}\">{text_html}</span>", css.join(";"))
    };
    if style.bold() {
        out = format!("<strong>{out}</strong>");
    }
    if style.italic() {
        out = format!("<em>{out}</em>");
    }
    if style.underline() {
        out = format!("<u>{out}</u>");
    }
    if style.strikethrough() {
        out = format!("<del>{out}</del>");
    }
    if style.superscript() {
        out = format!("<sup>{out}</sup>");
    }
    if style.subscript() {
        out = format!("<sub>{out}</sub>");
    }
    out
}

fn strip_non_math_markers(raw: &str) -> String {
    raw.chars()
        .filter(|&c| {
            !matches!(
                c,
                '\u{fddf}'
                    | '\u{fdd0}'..='\u{fdef}'
                    | '\u{fffc}'
                    | '\u{2061}'..='\u{2064}'
            )
        })
        .collect()
}

fn math_alnum_to_latex(ch: char) -> Option<String> {
    let cp = ch as u32;
    const UPPER: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const LOWER: &[u8] = b"abcdefghijklmnopqrstuvwxyz";
    let letter = |idx: u32, upper: bool| -> String {
        let tbl = if upper { UPPER } else { LOWER };
        (tbl[(idx as usize) % 26] as char).to_string()
    };
    let wrap = |cmd: &str, idx: u32, upper: bool| -> String {
        format!("\\{cmd}{{{}}}", letter(idx, upper))
    };

    match cp {
        // Bold A-Z / a-z
        0x1D400..=0x1D419 => Some(wrap("mathbf", cp - 0x1D400, true)),
        0x1D41A..=0x1D433 => Some(wrap("mathbf", cp - 0x1D41A, false)),
        // Italic A-Z / a-z
        0x1D434..=0x1D44D => Some(letter(cp - 0x1D434, true)),
        0x1D44E..=0x1D467 => Some(letter(cp - 0x1D44E, false)),
        // Bold Italic A-Z / a-z
        0x1D468..=0x1D481 => Some(wrap("boldsymbol", cp - 0x1D468, true)),
        0x1D482..=0x1D49B => Some(wrap("boldsymbol", cp - 0x1D482, false)),
        // Script / Bold Script
        0x1D49C..=0x1D4B5 => Some(wrap("mathcal", cp - 0x1D49C, true)),
        0x1D4B6..=0x1D4CF => Some(letter(cp - 0x1D4B6, false)),
        0x1D4D0..=0x1D4E9 => Some(wrap("mathcal", cp - 0x1D4D0, true)),
        0x1D4EA..=0x1D503 => Some(letter(cp - 0x1D4EA, false)),
        // Fraktur / Bold Fraktur
        0x1D504..=0x1D51D => Some(wrap("mathfrak", cp - 0x1D504, true)),
        0x1D51E..=0x1D537 => Some(wrap("mathfrak", cp - 0x1D51E, false)),
        0x1D56C..=0x1D585 => Some(wrap("mathfrak", cp - 0x1D56C, true)),
        0x1D586..=0x1D59F => Some(wrap("mathfrak", cp - 0x1D586, false)),
        // Double-struck
        0x1D538..=0x1D551 => Some(wrap("mathbb", cp - 0x1D538, true)),
        0x1D552..=0x1D56B => Some(wrap("mathbb", cp - 0x1D552, false)),
        // Sans-serif (regular / bold / italic / bold italic)
        0x1D5A0..=0x1D5B9 => Some(letter(cp - 0x1D5A0, true)),
        0x1D5BA..=0x1D5D3 => Some(letter(cp - 0x1D5BA, false)),
        0x1D5D4..=0x1D5ED => Some(wrap("mathbf", cp - 0x1D5D4, true)),
        0x1D5EE..=0x1D607 => Some(wrap("mathbf", cp - 0x1D5EE, false)),
        0x1D608..=0x1D621 => Some(letter(cp - 0x1D608, true)),
        0x1D622..=0x1D63B => Some(letter(cp - 0x1D622, false)),
        0x1D63C..=0x1D655 => Some(wrap("boldsymbol", cp - 0x1D63C, true)),
        0x1D656..=0x1D66F => Some(wrap("boldsymbol", cp - 0x1D656, false)),
        // Monospace
        0x1D670..=0x1D689 => Some(wrap("mathtt", cp - 0x1D670, true)),
        0x1D68A..=0x1D6A3 => Some(wrap("mathtt", cp - 0x1D68A, false)),
        // Dotless i / j
        0x1D6A4 => Some("\\imath ".to_string()),
        0x1D6A5 => Some("\\jmath ".to_string()),
        // Mathematical Greek (5 blocks of 58 chars: bold, italic, bold italic, sans bold, sans bold italic)
        0x1D6A8..=0x1D7CB => {
            const GREEK: &[&str] = &[
                "A", "B", "\\Gamma", "\\Delta", "E", "Z", "H", "\\Theta", "I", "K", "\\Lambda", "M",
                "N", "\\Xi", "O", "\\Pi", "P", "\\Theta", "\\Sigma", "T", "\\Upsilon", "\\Phi", "X",
                "\\Psi", "\\Omega", "\\nabla", "\\alpha", "\\beta", "\\gamma", "\\delta",
                "\\varepsilon", "\\zeta", "\\eta", "\\theta", "\\iota", "\\kappa", "\\lambda",
                "\\mu", "\\nu", "\\xi", "o", "\\pi", "\\rho", "\\varsigma", "\\sigma", "\\tau",
                "\\upsilon", "\\varphi", "\\chi", "\\psi", "\\omega", "\\partial", "\\epsilon",
                "\\vartheta", "\\varkappa", "\\phi", "\\varrho", "\\varpi",
            ];
            let idx = ((cp - 0x1D6A8) % 58) as usize;
            Some(GREEK[idx].to_string())
        }
        // Mathematical digits (5 blocks of 10 digits)
        0x1D7CE..=0x1D7FF => {
            let d = ((cp - 0x1D7CE) % 10) as u8;
            Some(((b'0' + d) as char).to_string())
        }
        _ => None,
    }
}

fn superscript_char(ch: char) -> Option<&'static str> {
    match ch {
        '⁰' => Some("0"),
        '¹' => Some("1"),
        '²' => Some("2"),
        '³' => Some("3"),
        '⁴' => Some("4"),
        '⁵' => Some("5"),
        '⁶' => Some("6"),
        '⁷' => Some("7"),
        '⁸' => Some("8"),
        '⁹' => Some("9"),
        '⁺' => Some("+"),
        '⁻' => Some("-"),
        '⁼' => Some("="),
        '⁽' => Some("("),
        '⁾' => Some(")"),
        'ⁿ' => Some("n"),
        'ⁱ' => Some("i"),
        _ => None,
    }
}

fn subscript_char(ch: char) -> Option<&'static str> {
    match ch {
        '₀' => Some("0"),
        '₁' => Some("1"),
        '₂' => Some("2"),
        '₃' => Some("3"),
        '₄' => Some("4"),
        '₅' => Some("5"),
        '₆' => Some("6"),
        '₇' => Some("7"),
        '₈' => Some("8"),
        '₉' => Some("9"),
        '₊' => Some("+"),
        '₋' => Some("-"),
        '₌' => Some("="),
        '₍' => Some("("),
        '₎' => Some(")"),
        'ₐ' => Some("a"),
        'ₑ' => Some("e"),
        'ₒ' => Some("o"),
        'ₓ' => Some("x"),
        'ₕ' => Some("h"),
        'ₖ' => Some("k"),
        'ₗ' => Some("l"),
        'ₘ' => Some("m"),
        'ₙ' => Some("n"),
        'ₚ' => Some("p"),
        'ₛ' => Some("s"),
        'ₜ' => Some("t"),
        _ => None,
    }
}

fn normalize_math_char_to_latex(ch: char) -> Option<String> {
    if matches!(ch, '\u{2061}'..='\u{2064}' | '\u{fddf}' | '\u{fffc}' | '\u{feff}' | '\u{200b}') {
        return Some(String::new());
    }
    if let Some(m) = math_alnum_to_latex(ch) {
        return Some(m);
    }
    let mapped = match ch {
        // Letterlike symbols
        'ℎ' => "h",
        'ℓ' => "\\ell",
        'ℏ' => "\\hbar",
        'ℝ' => "\\mathbb{R}",
        'ℕ' => "\\mathbb{N}",
        'ℤ' => "\\mathbb{Z}",
        'ℚ' => "\\mathbb{Q}",
        'ℂ' => "\\mathbb{C}",
        'ℙ' => "\\mathbb{P}",
        'ℰ' => "\\mathcal{E}",
        'ℱ' => "\\mathcal{F}",
        'ℋ' => "\\mathcal{H}",
        'ℐ' => "\\mathcal{I}",
        'ℒ' => "\\mathcal{L}",
        'ℳ' => "\\mathcal{M}",
        'ℛ' => "\\mathcal{R}",
        'ℬ' => "\\mathcal{B}",
        'ℯ' => "e",
        'ℊ' => "g",
        'ℴ' => "o",
        'ℑ' => "\\Im",
        'ℜ' => "\\Re",
        'ℵ' => "\\aleph",
        // Greek letters
        'Γ' => "\\Gamma",
        'Δ' => "\\Delta",
        'Θ' => "\\Theta",
        'Λ' => "\\Lambda",
        'Ξ' => "\\Xi",
        'Π' => "\\Pi",
        'Σ' => "\\Sigma",
        'Υ' => "\\Upsilon",
        'Φ' => "\\Phi",
        'Ψ' => "\\Psi",
        'Ω' => "\\Omega",
        'α' => "\\alpha",
        'β' => "\\beta",
        'γ' => "\\gamma",
        'δ' => "\\delta",
        'ε' => "\\varepsilon",
        'ϵ' => "\\epsilon",
        'ζ' => "\\zeta",
        'η' => "\\eta",
        'θ' => "\\theta",
        'ϑ' => "\\vartheta",
        'ι' => "\\iota",
        'κ' => "\\kappa",
        'ϰ' => "\\varkappa",
        'λ' => "\\lambda",
        'μ' => "\\mu",
        'ν' => "\\nu",
        'ξ' => "\\xi",
        'π' => "\\pi",
        'ϖ' => "\\varpi",
        'ρ' => "\\rho",
        'ϱ' => "\\varrho",
        'σ' => "\\sigma",
        'ς' => "\\varsigma",
        'τ' => "\\tau",
        'υ' => "\\upsilon",
        'φ' => "\\varphi",
        'ϕ' => "\\phi",
        'χ' => "\\chi",
        'ψ' => "\\psi",
        'ω' => "\\omega",
        // Operators & relations
        '−' | '–' => "-",
        '×' => "\\times",
        '÷' => "\\div",
        '±' => "\\pm",
        '∓' => "\\mp",
        '≤' => "\\le",
        '≥' => "\\ge",
        '≠' => "\\ne",
        '≈' => "\\approx",
        '≡' => "\\equiv",
        '∝' => "\\propto",
        '∼' => "\\sim",
        '≃' => "\\simeq",
        '≅' => "\\cong",
        '∞' => "\\infty",
        '→' => "\\to",
        '←' => "\\leftarrow",
        '↔' => "\\leftrightarrow",
        '⇒' => "\\Rightarrow",
        '⇐' => "\\Leftarrow",
        '⇔' => "\\Leftrightarrow",
        '↦' => "\\mapsto",
        '↑' => "\\uparrow",
        '↓' => "\\downarrow",
        '·' | '⋅' | '∙' => "\\cdot",
        '∘' => "\\circ",
        '∗' => "*",
        '∂' => "\\partial",
        '∇' => "\\nabla",
        '∑' => "\\sum",
        '∏' => "\\prod",
        '∫' => "\\int",
        '∬' => "\\iint",
        '∭' => "\\iiint",
        '∮' => "\\oint",
        '√' => "\\sqrt",
        '∈' => "\\in",
        '∉' => "\\notin",
        '∋' => "\\ni",
        '⊂' => "\\subset",
        '⊃' => "\\supset",
        '⊆' => "\\subseteq",
        '⊇' => "\\supseteq",
        '⊈' => "\\nsubseteq",
        '⊉' => "\\nsupseteq",
        '∪' => "\\cup",
        '∩' => "\\cap",
        '⋃' => "\\bigcup",
        '⋂' => "\\bigcap",
        '∖' => "\\setminus",
        '∅' => "\\emptyset",
        '∀' => "\\forall",
        '∃' => "\\exists",
        '∄' => "\\nexists",
        '¬' => "\\neg",
        '∧' => "\\land",
        '∨' => "\\lor",
        '⊕' => "\\oplus",
        '⊗' => "\\otimes",
        '⊥' => "\\perp",
        '∥' => "\\parallel",
        '∠' => "\\angle",
        '°' => "^\\circ",
        '′' => "'",
        '″' => "''",
        '‴' => "'''",
        '…' => "\\ldots",
        '⋯' => "\\cdots",
        '⋮' => "\\vdots",
        '⋱' => "\\ddots",
        '⟨' | '〈' => "\\langle",
        '⟩' | '〉' => "\\rangle",
        '⌈' => "\\lceil",
        '⌉' => "\\rceil",
        '⌊' => "\\lfloor",
        '⌋' => "\\rfloor",
        '‖' => "\\|",
        '{' => "\\{",
        '}' => "\\}",
        '%' => "\\%",
        '#' => "\\#",
        '&' => "\\&",
        '\u{00a0}' => " ",
        _ => return None,
    };
    Some(mapped.to_string())
}

fn push_latex_token(out: &mut String, tok: &str) {
    if tok.is_empty() {
        return;
    }
    if let Some(first) = tok.chars().next() {
        if first.is_ascii_alphabetic() {
            // If `out` ends with a LaTeX control word like `\alpha`, separate with a space.
            if let Some(slash) = out.rfind('\\') {
                let tail = &out[slash + 1..];
                if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_alphabetic()) {
                    out.push(' ');
                }
            }
        }
    }
    out.push_str(tok);
}

fn normalize_math_text_to_latex(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if let Some(s) = superscript_char(chars[i]) {
            let mut grp = String::from(s);
            i += 1;
            while i < chars.len() {
                if let Some(s2) = superscript_char(chars[i]) {
                    grp.push_str(s2);
                    i += 1;
                } else {
                    break;
                }
            }
            out.push_str(&format!("^{{{grp}}}"));
            continue;
        }
        if let Some(s) = subscript_char(chars[i]) {
            let mut grp = String::from(s);
            i += 1;
            while i < chars.len() {
                if let Some(s2) = subscript_char(chars[i]) {
                    grp.push_str(s2);
                    i += 1;
                } else {
                    break;
                }
            }
            out.push_str(&format!("_{{{grp}}}"));
            continue;
        }
        if let Some(tok) = normalize_math_char_to_latex(chars[i]) {
            push_latex_token(&mut out, &tok);
        } else {
            let mut buf = [0u8; 4];
            push_latex_token(&mut out, chars[i].encode_utf8(&mut buf));
        }
        i += 1;
    }
    out
}

fn delim_to_latex(ch: Option<char>, fallback: &str) -> String {
    match ch {
        None | Some('\0') => ".".to_string(),
        Some('(') => "(".to_string(),
        Some(')') => ")".to_string(),
        Some('[') => "[".to_string(),
        Some(']') => "]".to_string(),
        Some('{') => "\\{".to_string(),
        Some('}') => "\\}".to_string(),
        Some('|') => "|".to_string(),
        Some('‖') => "\\|".to_string(),
        Some('⟨') | Some('〈') => "\\langle".to_string(),
        Some('⟩') | Some('〉') => "\\rangle".to_string(),
        Some('⌈') => "\\lceil".to_string(),
        Some('⌉') => "\\rceil".to_string(),
        Some('⌊') => "\\lfloor".to_string(),
        Some('⌋') => "\\rfloor".to_string(),
        Some(c) => {
            if fallback.is_empty() {
                c.to_string()
            } else {
                normalize_math_char_to_latex(c).unwrap_or_else(|| c.to_string())
            }
        }
    }
}

fn nary_op_to_latex(ch: Option<char>) -> String {
    match ch {
        Some('∑') => "\\sum".to_string(),
        Some('∏') => "\\prod".to_string(),
        Some('∐') => "\\coprod".to_string(),
        Some('∫') => "\\int".to_string(),
        Some('∬') => "\\iint".to_string(),
        Some('∭') => "\\iiint".to_string(),
        Some('∮') => "\\oint".to_string(),
        Some('⋃') | Some('∪') => "\\bigcup".to_string(),
        Some('⋂') | Some('∩') => "\\bigcap".to_string(),
        Some('⋁') | Some('∨') => "\\bigvee".to_string(),
        Some('⋀') | Some('∧') => "\\bigwedge".to_string(),
        Some('⨁') | Some('⊕') => "\\bigoplus".to_string(),
        Some('⨂') | Some('⊗') => "\\bigotimes".to_string(),
        Some(c) => normalize_math_char_to_latex(c).unwrap_or_else(|| c.to_string()),
        None => "\\int".to_string(),
    }
}

fn accent_cmd(ch: Option<char>) -> &'static str {
    match ch {
        Some('^') | Some('\u{0302}') | Some('ˆ') => "\\hat",
        Some('~') | Some('\u{0303}') | Some('˜') => "\\tilde",
        Some('ˉ') | Some('¯') | Some('\u{0304}') | Some('−') => "\\bar",
        Some('\u{20D7}') | Some('→') => "\\vec",
        Some('˙') | Some('\u{0307}') => "\\dot",
        Some('¨') | Some('\u{0308}') => "\\ddot",
        Some('˘') | Some('\u{0306}') => "\\breve",
        Some('ˇ') | Some('\u{030C}') => "\\check",
        Some('\u{0301}') => "\\acute",
        Some('\u{0300}') => "\\grave",
        _ => "\\bar",
    }
}

fn format_math_by_spec(
    object_type: MathObjectType,
    ch: Option<char>,
    ch1: Option<char>,
    ch2: Option<char>,
    column: Option<u8>,
    args: &[String],
) -> String {
    let arg = |i: usize| args.get(i).map(|s| s.trim()).unwrap_or("");
    match object_type {
        MathObjectType::Fraction | MathObjectType::SlashedFraction => {
            format!("\\frac{{{}}}{{{}}}", arg(0), arg(1))
        }
        MathObjectType::Stack => {
            if args.len() >= 2 {
                format!("\\binom{{{}}}{{{}}}", arg(0), arg(1))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::Superscript => {
            let base = arg(0);
            let sup = arg(1);
            if base.is_empty() {
                format!("^{{{sup}}}")
            } else {
                format!("{{{base}}}^{{{sup}}}")
            }
        }
        MathObjectType::Subscript => {
            let base = arg(0);
            let sub = arg(1);
            if base.is_empty() {
                format!("_{{{sub}}}")
            } else {
                format!("{{{base}}}_{{{sub}}}")
            }
        }
        MathObjectType::SubSup => {
            let base = arg(0);
            let sub = arg(1);
            let sup = arg(2);
            match (sub.is_empty(), sup.is_empty()) {
                (true, true) => base.to_string(),
                (false, true) => format!("{{{base}}}_{{{sub}}}"),
                (true, false) => format!("{{{base}}}^{{{sup}}}"),
                (false, false) => format!("{{{base}}}_{{{sub}}}^{{{sup}}}"),
            }
        }
        MathObjectType::LeftSubSup => {
            if args.len() >= 3 {
                let sub = arg(0);
                let sup = arg(1);
                let base = arg(2);
                format!("{{}}_{{{sub}}}^{{{sup}}}{{{base}}}")
            } else if args.len() == 2 {
                format!("{{}}_{{{}}}{{{}}}", arg(0), arg(1))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::Radical => {
            if args.len() >= 2 {
                let deg = arg(0);
                let body = arg(1);
                if deg.is_empty() {
                    format!("\\sqrt{{{body}}}")
                } else {
                    format!("\\sqrt[{deg}]{{{body}}}")
                }
            } else {
                format!("\\sqrt{{{}}}", arg(0))
            }
        }
        MathObjectType::Brackets => {
            let open = delim_to_latex(ch, "(");
            let close = delim_to_latex(ch1, ")");
            let open = if open == "." && ch.is_none() { "(".to_string() } else { open };
            let close = if close == "." && ch1.is_none() { ")".to_string() } else { close };
            format!("\\left{open} {} \\right{close}", arg(0))
        }
        MathObjectType::BracketsWithSeps => {
            let open = delim_to_latex(ch, "(");
            let close = delim_to_latex(ch1, ")");
            let sep = match ch2 {
                Some('|') => " \\middle| ".to_string(),
                Some(c) if c != '\0' => format!(" {} ", normalize_math_char_to_latex(c).unwrap_or_else(|| c.to_string())),
                _ => " \\middle| ".to_string(),
            };
            let body = args.iter().map(|s| s.trim()).collect::<Vec<_>>().join(&sep);
            format!("\\left{open} {body} \\right{close}")
        }
        MathObjectType::Nary => {
            let op = nary_op_to_latex(ch);
            match args.len() {
                0 => op,
                1 => format!("{op} {}", arg(0)),
                2 => {
                    let sub = arg(0);
                    let body = arg(1);
                    if sub.is_empty() {
                        format!("{op} {body}")
                    } else {
                        format!("{op}_{{{sub}}} {body}")
                    }
                }
                _ => {
                    let sub = arg(0);
                    let sup = arg(1);
                    let body = args[2..].iter().map(|s| s.trim()).collect::<Vec<_>>().join(" ");
                    let mut out = op;
                    if !sub.is_empty() {
                        out.push_str(&format!("_{{{sub}}}"));
                    }
                    if !sup.is_empty() {
                        out.push_str(&format!("^{{{sup}}}"));
                    }
                    if !body.is_empty() {
                        out.push(' ');
                        out.push_str(&body);
                    }
                    out
                }
            }
        }
        MathObjectType::Accent => format!("{}{{{}}}", accent_cmd(ch), arg(0)),
        MathObjectType::Overbar => format!("\\overline{{{}}}", arg(0)),
        MathObjectType::Underbar => format!("\\underline{{{}}}", arg(0)),
        MathObjectType::BoxedFormula => format!("\\boxed{{{}}}", arg(0)),
        MathObjectType::UpperLimit => {
            if args.len() >= 2 {
                format!("\\overset{{{}}}{{{}}}", arg(1), arg(0))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::LowerLimit => {
            if args.len() >= 2 {
                format!("\\underset{{{}}}{{{}}}", arg(1), arg(0))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::StretchStack => {
            if args.len() >= 2 {
                format!("\\overset{{{}}}{{{}}}", arg(1), arg(0))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::Matrix => {
            let cols = column.map(usize::from).filter(|&c| c > 0).unwrap_or(1);
            let rows: Vec<String> = args
                .chunks(cols)
                .map(|row| row.iter().map(|c| c.trim()).collect::<Vec<_>>().join(" & "))
                .collect();
            format!("\\begin{{matrix}} {} \\end{{matrix}}", rows.join(" \\\\ "))
        }
        MathObjectType::EquationArray => {
            let lines: Vec<&str> = args.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
            if lines.len() <= 1 {
                lines.first().copied().unwrap_or("").to_string()
            } else {
                format!("\\begin{{aligned}} {} \\end{{aligned}}", lines.join(" \\\\ "))
            }
        }
        MathObjectType::FunctionApply => {
            if args.len() >= 2 {
                format!("{} {}", arg(0), arg(1))
            } else {
                arg(0).to_string()
            }
        }
        MathObjectType::PlainText => format!("\\text{{{}}}", arg(0)),
        MathObjectType::Box
        | MathObjectType::Phantom
        | MathObjectType::SimpleText
        | MathObjectType::OpChar => args
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
    }
}

fn format_math_object(obj: Option<&MathInlineObject>, args: &[String]) -> String {
    let arg = |i: usize| args.get(i).map(|s| s.trim()).unwrap_or("");
    let Some(obj) = obj else {
        return match args.len() {
            0 => String::new(),
            1 => arg(0).to_string(),
            2 => format!("\\frac{{{}}}{{{}}}", arg(0), arg(1)),
            _ => args.iter().map(|s| s.trim()).collect::<Vec<_>>().join(" "),
        };
    };
    format_math_by_spec(
        obj.object_type(),
        obj.char(),
        obj.char1(),
        obj.char2(),
        obj.column(),
        args,
    )
}

fn parse_math_seq(
    chars: &[char],
    pos: &mut usize,
    objects: &[MathInlineObject],
    obj_cursor: &mut usize,
    stop_at_delim: bool,
) -> (String, Option<char>) {
    let mut out = String::new();
    let mut plain = String::new();
    let flush_plain = |buf: &mut String, dst: &mut String| {
        if !buf.is_empty() {
            let norm = normalize_math_text_to_latex(buf);
            push_latex_token(dst, &norm);
            buf.clear();
        }
    };

    while *pos < chars.len() {
        let ch = chars[*pos];
        match ch {
            '\u{fdd0}' => {
                flush_plain(&mut plain, &mut out);
                *pos += 1;
                let obj = objects.get(*obj_cursor);
                if *obj_cursor < objects.len() {
                    *obj_cursor += 1;
                }
                let mut args = Vec::new();
                loop {
                    let (part, stop) = parse_math_seq(chars, pos, objects, obj_cursor, true);
                    args.push(part);
                    match stop {
                        Some('\u{fdee}') => continue,
                        _ => break,
                    }
                }
                let rendered = format_math_object(obj, &args);
                push_latex_token(&mut out, &rendered);
            }
            '\u{fdee}' | '\u{fdef}' => {
                if stop_at_delim {
                    flush_plain(&mut plain, &mut out);
                    *pos += 1;
                    return (out, Some(ch));
                }
                *pos += 1;
            }
            _ => {
                plain.push(ch);
                *pos += 1;
            }
        }
    }
    flush_plain(&mut plain, &mut out);
    (out, None)
}

fn convert_onenote_math_to_latex(
    raw: &str,
    objects: &[MathInlineObject],
    obj_cursor: &mut usize,
) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut pos = 0;
    let (latex, _) = parse_math_seq(&chars, &mut pos, objects, obj_cursor, false);
    latex.trim().to_string()
}

fn inline_equation_html(latex: &str) -> String {
    let escaped = escape_html(latex);
    format!(
        "<span class=\"inline-equation\" data-latex=\"{escaped}\" contenteditable=\"false\" title=\"点击编辑公式\">{escaped}</span>"
    )
}

fn has_math_delimiters(s: &str) -> bool {
    s.chars().any(|c| matches!(c, '\u{fdd0}' | '\u{fdee}' | '\u{fdef}'))
}

fn has_math_symbols(s: &str) -> bool {
    s.chars().any(|c| {
        let cp = c as u32;
        (0x1D400..=0x1D7FF).contains(&cp)
            || superscript_char(c).is_some()
            || subscript_char(c).is_some()
            || matches!(
                c,
                '=' | '+' | '-' | '−' | '×' | '÷' | '±' | '∓' | '≤' | '≥' | '≠' | '≈' | '≡'
                    | '∑' | '∏' | '∫' | '∬' | '∭' | '∮' | '√' | '∂' | '∇' | '∞' | '∈' | '∉'
                    | '⊂' | '⊃' | '⊆' | '⊇' | '∪' | '∩' | '∀' | '∃' | '→' | '←' | '↔' | '⇒'
                    | '⇔' | '^' | '_' | '/' | '·' | '⋅'
            )
    })
}

fn is_math_run(seg: &str, style: &ParagraphStyling) -> bool {
    if has_math_delimiters(seg) || style.math_formatting() {
        return true;
    }
    let is_cambria_math = style
        .font()
        .map(|f| f.trim().eq_ignore_ascii_case("Cambria Math"))
        .unwrap_or(false);
    is_cambria_math && has_math_symbols(seg)
}

fn update_math_depth(seg: &str, depth: &mut usize) {
    for ch in seg.chars() {
        if ch == '\u{fdd0}' {
            *depth += 1;
        } else if ch == '\u{fdef}' {
            *depth = depth.saturating_sub(1);
        }
    }
}

fn render_math_segments(
    segs: &[(String, bool, bool)],
    objects: &[MathInlineObject],
    obj_cursor: &mut usize,
) -> String {
    let mut out = String::new();
    let mut chunk = String::new();
    let mut depth = 0usize;

    let flush_chunk = |buf: &mut String, dst: &mut String, cursor: &mut usize| {
        if buf.is_empty() {
            return;
        }
        let converted = convert_onenote_math_to_latex(buf, objects, cursor);
        buf.clear();
        push_latex_token(dst, &converted);
    };

    for (text, is_sup, is_sub) in segs {
        if text.is_empty() {
            continue;
        }
        if depth == 0 && (*is_sup || *is_sub) && !has_math_delimiters(text) {
            flush_chunk(&mut chunk, &mut out, obj_cursor);
            let norm = normalize_math_text_to_latex(text).trim().to_string();
            if !norm.is_empty() {
                if *is_sup {
                    out.push_str(&format!("^{{{norm}}}"));
                } else {
                    out.push_str(&format!("_{{{norm}}}"));
                }
            }
        } else {
            update_math_depth(text, &mut depth);
            chunk.push_str(text);
        }
    }
    flush_chunk(&mut chunk, &mut out, obj_cursor);
    out.trim().to_string()
}

fn note_tag_semantic_kind(tag: &NoteTag) -> Option<&'static str> {
    let def = tag.definition()?;
    match def.shape() {
        NoteTagShape::YellowStar
        | NoteTagShape::BlueStar
        | NoteTagShape::GreenStar
        | NoteTagShape::HighPriority
        | NoteTagShape::TimeSensitive
        | NoteTagShape::BlueEightPointStar
        | NoteTagShape::GreenEightPointStar
        | NoteTagShape::YellowEightPointStar => return Some("important"),
        NoteTagShape::QuestionMark
        | NoteTagShape::QuestionBalloon
        | NoteTagShape::PersonWithExclamationMark => return Some("issue"),
        NoteTagShape::LightBulb | NoteTagShape::OpenBook | NoteTagShape::YellowKey => {
            return Some("definition")
        }
        _ => {}
    }
    let label = def.label().trim().to_ascii_lowercase();
    let label_raw = def.label();
    if label.contains("important")
        || label.contains("critical")
        || label_raw.contains("重要")
        || label_raw.contains("关键")
    {
        Some("important")
    } else if label.contains("question")
        || label.contains("issue")
        || label_raw.contains("问题")
        || label_raw.contains("讨论")
    {
        Some("issue")
    } else if label.contains("definition")
        || label.contains("idea")
        || label_raw.contains("定义")
        || label_raw.contains("想法")
    {
        Some("definition")
    } else {
        None
    }
}

fn semantic_tag_html(kind: &str) -> &'static str {
    match kind {
        "important" => "<span class=\"semantic-tag\" data-semantic-tag=\"important\" contenteditable=\"false\">★ 重要</span>&#8203;",
        "issue" => "<span class=\"semantic-tag\" data-semantic-tag=\"issue\" contenteditable=\"false\">! 问题</span>&#8203;",
        "definition" => "<span class=\"semantic-tag\" data-semantic-tag=\"definition\" contenteditable=\"false\">◆ 定义</span>&#8203;",
        _ => "",
    }
}

fn wrap_paragraph_html_with_spec(
    inner: &str,
    style_id: Option<&str>,
    align: ParagraphAlignment,
) -> String {
    let style_id = style_id
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let align_attr = match align {
        ParagraphAlignment::Center => " style=\"text-align:center\"",
        ParagraphAlignment::Right => " style=\"text-align:right\"",
        _ => "",
    };
    let content = if inner.trim().is_empty() { "<br>" } else { inner };
    match style_id.as_str() {
        "h1" | "title" => format!("<h1{align_attr}>{content}</h1>"),
        "h2" => format!("<h2{align_attr}>{content}</h2>"),
        "h3" => format!("<h3{align_attr}>{content}</h3>"),
        "h4" => format!("<h4{align_attr}>{content}</h4>"),
        "h5" => format!("<h5{align_attr}>{content}</h5>"),
        "h6" => format!("<h6{align_attr}>{content}</h6>"),
        "quote" | "cite" => format!("<blockquote><p{align_attr}>{content}</p></blockquote>"),
        "code" => format!("<pre class=\"code-block\" data-lang=\"plaintext\"><code>{content}</code></pre>"),
        _ => format!("<p{align_attr}>{content}</p>"),
    }
}

fn wrap_paragraph_html(inner: &str, style: &ParagraphStyling, align: ParagraphAlignment) -> String {
    wrap_paragraph_html_with_spec(inner, style.style_id(), align)
}

fn compute_utf16_run_ranges(
    total_utf16_len: usize,
    indices: &[u32],
    style_count: usize,
) -> Vec<(usize, usize, Option<usize>)> {
    let mut ranges = Vec::with_capacity(indices.len() + 1);
    let mut start = 0usize;
    for (i, end_u16) in indices.iter().enumerate() {
        let end = (*end_u16 as usize).min(total_utf16_len);
        if end < start {
            continue;
        }
        ranges.push((start, end, (i < style_count).then_some(i)));
        start = end;
    }
    if start < total_utf16_len {
        ranges.push((start, total_utf16_len, (indices.len() < style_count).then_some(indices.len())));
    }
    ranges
}

fn render_rich_text(rt: &RichText) -> String {
    let raw = rt.text();
    let utf16: Vec<u16> = raw.encode_utf16().collect();
    let indices = rt.text_run_indices();
    let styles = rt.text_run_formatting();
    let links = rt.hyperlinks();
    let math_objects = rt.math_inline_objects();
    let mut obj_cursor = 0usize;

    let mut html = String::new();
    let flush_math = |segs: &mut Vec<(String, bool, bool)>, out: &mut String, cursor: &mut usize| {
        if segs.is_empty() {
            return;
        }
        let latex = render_math_segments(segs, math_objects, cursor);
        segs.clear();
        if !latex.is_empty() {
            out.push_str(&inline_equation_html(&latex));
        }
    };

    if indices.is_empty() || styles.is_empty() {
        if is_math_run(raw, rt.paragraph_style()) {
            let latex = convert_onenote_math_to_latex(raw, math_objects, &mut obj_cursor);
            if !latex.is_empty() {
                html.push_str(&inline_equation_html(&latex));
            }
        } else {
            let clean = strip_non_math_markers(raw);
            html.push_str(&apply_inline_style(
                &escape_html_with_breaks(&clean),
                rt.paragraph_style(),
            ));
        }
    } else {
        let mut math_segs: Vec<(String, bool, bool)> = Vec::new();
        let mut math_depth = 0usize;
        for (start, end, style_idx) in compute_utf16_run_ranges(utf16.len(), indices, styles.len()) {
            let style = style_idx
                .and_then(|idx| styles.get(idx))
                .unwrap_or_else(|| rt.paragraph_style());
            if style.hidden() && math_depth == 0 {
                continue;
            }
            let raw_seg = String::from_utf16_lossy(&utf16[start..end]);
            if raw_seg.is_empty() {
                continue;
            }
            if math_depth > 0 || is_math_run(&raw_seg, style) {
                update_math_depth(&raw_seg, &mut math_depth);
                math_segs.push((raw_seg, style.superscript(), style.subscript()));
            } else {
                flush_math(&mut math_segs, &mut html, &mut obj_cursor);
                let clean_seg = strip_non_math_markers(&raw_seg);
                if !clean_seg.is_empty() {
                    let mut rendered =
                        apply_inline_style(&escape_html_with_breaks(&clean_seg), style);
                    if let Some(link) = links
                        .iter()
                        .find(|l| (l.start() as usize) <= start && end <= (l.end() as usize))
                    {
                        let target = link.target().trim();
                        if target.starts_with("http://")
                            || target.starts_with("https://")
                            || target.starts_with("mailto:")
                        {
                            rendered = format!(
                                "<a class=\"external-link\" href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{rendered}</a>",
                                escape_html(target)
                            );
                        }
                    }
                    html.push_str(&rendered);
                }
            }
        }
        flush_math(&mut math_segs, &mut html, &mut obj_cursor);
    }

    // Prepend todo checkbox and/or semantic tags (deduplicated per paragraph)
    let mut prefix = String::new();
    let mut saw_todo = false;
    let mut saw_important = false;
    let mut saw_issue = false;
    let mut saw_definition = false;
    for tag in rt.note_tags() {
        if tag.item_status().task_tag() && !saw_todo {
            saw_todo = true;
            let checked = if tag.item_status().completed() { "true" } else { "false" };
            prefix.push_str(&format!(
                "<span class=\"todo\" data-checked=\"{checked}\" contenteditable=\"false\"></span>\u{00a0}"
            ));
        } else if let Some(kind) = note_tag_semantic_kind(tag) {
            match kind {
                "important" if !saw_important => {
                    saw_important = true;
                    prefix.push_str(semantic_tag_html(kind));
                }
                "issue" if !saw_issue => {
                    saw_issue = true;
                    prefix.push_str(semantic_tag_html(kind));
                }
                "definition" if !saw_definition => {
                    saw_definition = true;
                    prefix.push_str(semantic_tag_html(kind));
                }
                _ => {}
            }
        }
    }

    if !prefix.is_empty() {
        html = format!("{prefix}{html}");
    }

    wrap_paragraph_html(&html, rt.paragraph_style(), rt.paragraph_alignment())
}

fn collect_ink_strokes<'a>(ink: &'a Ink, out: &mut Vec<&'a InkStroke>) {
    for stroke in ink.ink_strokes() {
        out.push(stroke);
    }
    for group in ink.child_groups() {
        collect_ink_strokes(group, out);
    }
}

fn render_ink_svg(ink: &Ink) -> Option<String> {
    let mut strokes = Vec::new();
    collect_ink_strokes(ink, &mut strokes);
    if strokes.is_empty() {
        return None;
    }

    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut paths = Vec::new();

    for stroke in &strokes {
        let pts = stroke.absolute_path();
        if pts.len() < 2 {
            continue;
        }
        let mut d = String::new();
        for (idx, p) in pts.iter().enumerate() {
            let x = p.x() * 0.0378; // 0.01 mm -> px approx
            let y = p.y() * 0.0378;
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
                if idx == 0 {
                    d.push_str(&format!("M{x:.1},{y:.1}"));
                } else {
                    d.push_str(&format!("L{x:.1},{y:.1}"));
                }
            }
        }
        if d.is_empty() {
            continue;
        }
        let color = stroke
            .color()
            .map(|c| {
                let bytes = c.to_le_bytes();
                format!("#{:02x}{:02x}{:02x}", bytes[0], bytes[1], bytes[2])
            })
            .unwrap_or_else(|| "#22252a".to_string());
        let width = (stroke.width() * 0.0378).clamp(1.2, 16.0);
        let opacity = stroke
            .transparency()
            .map(|t| (1.0 - f32::from(t) / 255.0).clamp(0.15, 1.0))
            .unwrap_or(1.0);
        paths.push(format!(
            "<path d=\"{d}\" fill=\"none\" stroke=\"{color}\" stroke-width=\"{width:.1}\" stroke-opacity=\"{opacity:.2}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>"
        ));
    }

    if paths.is_empty() || !min_x.is_finite() || !min_y.is_finite() {
        return None;
    }
    let pad = 8.0;
    let w = (max_x - min_x + pad * 2.0).clamp(48.0, 900.0);
    let h = (max_y - min_y + pad * 2.0).clamp(32.0, 900.0);
    let vx = min_x - pad;
    let vy = min_y - pad;
    Some(format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w:.0}\" height=\"{h:.0}\" viewBox=\"{vx:.1} {vy:.1} {w:.1} {h:.1}\" style=\"max-width:100%;height:auto;display:block;\">{}</svg>",
        paths.join("")
    ))
}

fn push_ink_svg_as_image(
    ink: &Ink,
    images: &mut Vec<OfflineOneNoteImage>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> Option<String> {
    let svg = render_ink_svg(ink)?;
    let bytes = svg.as_bytes();
    let token = format!("ONENOTEOFFLINEIMG{}END", *img_counter);
    *img_counter += 1;
    let filename = format!("onenote-ink-{}.svg", *img_counter);
    let (staged_sha256, staged_ext, data_base64) = match staging_app
        .and_then(|app| crate::vault::stage_import_bytes(app, bytes, "svg").ok())
    {
        Some((sha, ext)) => (Some(sha), Some(ext), String::new()),
        None => (None, None, crate::vault::base64_encode(bytes)),
    };
    images.push(OfflineOneNoteImage {
        token: token.clone(),
        filename,
        mime: "image/svg+xml".to_string(),
        data_base64,
        staged_sha256,
        staged_ext,
        size: bytes.len(),
        width: None,
        alt: Some("OneNote 手写墨迹".to_string()),
    });
    Some(token)
}

fn push_image(
    img: &Image,
    images: &mut Vec<OfflineOneNoteImage>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> Option<String> {
    let img_idx = *img_counter;
    *img_counter += 1;

    let primary_ext = img
        .extension()
        .unwrap_or("png")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    let raw_display_name = img
        .image_filename()
        .map(|s| sanitize_name(s, "image"))
        .unwrap_or_else(|| format!("onenote-image-{}.{primary_ext}", img_idx + 1));

    let try_read_web = || -> Option<Result<(Vec<u8>, String), ReadBoundedError>> {
        let web_pic = img.web_picture()?;
        let web_ext = web_pic
            .extension()
            .unwrap_or("png")
            .trim_start_matches('.')
            .to_ascii_lowercase();
        Some(read_bounded(web_pic.read(), MAX_IMAGE_BYTES).map(|b| (b, web_ext)))
    };

    let primary_status = img.data_status();
    let try_read_primary = || -> Option<Result<(Vec<u8>, String), ReadBoundedError>> {
        if primary_status != FileDataStatus::Available {
            return None;
        }
        let reader = img.read()?;
        Some(read_bounded(reader, MAX_IMAGE_BYTES).map(|b| (b, primary_ext.clone())))
    };

    let prefer_web_first =
        matches!(primary_ext.as_str(), "emf" | "wmf" | "tiff" | "tif")
            || primary_status != FileDataStatus::Available;

    let read_result: Result<(Vec<u8>, String), ReadBoundedError> = if prefer_web_first {
        match try_read_web() {
            Some(Ok(ok)) => Ok(ok),
            web_err => match try_read_primary() {
                Some(Ok(ok)) => Ok(ok),
                Some(Err(e)) => Err(e),
                None => match web_err {
                    Some(Err(e)) => Err(e),
                    _ => Err(ReadBoundedError::Empty),
                },
            },
        }
    } else {
        match try_read_primary() {
            Some(Ok(ok)) => Ok(ok),
            primary_err => match try_read_web() {
                Some(Ok(ok)) => Ok(ok),
                _ => match primary_err {
                    Some(Err(e)) => Err(e),
                    _ => Err(ReadBoundedError::Empty),
                },
            },
        }
    };

    let (bytes, ext) = match read_result {
        Ok(pair) => pair,
        Err(ReadBoundedError::TooLarge) => {
            let loc = current_parse_location_suffix();
            push_parse_warning(format!(
                "图片「{raw_display_name}」体积超过 50 MiB 限制，已跳过{loc}"
            ));
            return None;
        }
        Err(ReadBoundedError::Empty) => {
            record_page_skipped_image(primary_status);
            return None;
        }
        Err(ReadBoundedError::Io(err)) => {
            let loc = current_parse_location_suffix();
            push_parse_warning(format!(
                "图片「{raw_display_name}」读取失败（{err}），已跳过{loc}"
            ));
            return None;
        }
    };

    let (bytes, ext) = if crate::win_image_convert::needs_legacy_image_conversion(&ext, &bytes) {
        if let Some(png_bytes) = crate::win_image_convert::convert_legacy_image_to_png(&bytes) {
            (png_bytes, "png".to_string())
        } else {
            (bytes, ext)
        }
    } else {
        (bytes, ext)
    };

    let raw_name = {
        let base = img
            .image_filename()
            .map(|s| sanitize_name(s, "image"))
            .unwrap_or_else(|| format!("onenote-image-{}.{ext}", img_idx + 1));
        if ext == "png" {
            crate::win_image_convert::rename_legacy_image_filename_to_png(&base)
        } else {
            base
        }
    };
    let mime = guess_image_mime(&ext).to_string();
    let width = img
        .picture_width()
        .or_else(|| img.layout_max_width())
        .map(|w| (f64::from(w) * HALF_INCH_TO_PX).round().clamp(48.0, 900.0) as u32);
    let alt = img
        .alt_text()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let token = format!("ONENOTEOFFLINEIMG{img_idx}END");
    let size = bytes.len();
    let (staged_sha256, staged_ext, data_base64) = match staging_app
        .and_then(|app| crate::vault::stage_import_bytes(app, &bytes, &ext).ok())
    {
        Some((sha, s_ext)) => (Some(sha), Some(s_ext), String::new()),
        None => (None, None, crate::vault::base64_encode(&bytes)),
    };
    images.push(OfflineOneNoteImage {
        token: token.clone(),
        filename: raw_name,
        mime,
        data_base64,
        staged_sha256,
        staged_ext,
        size,
        width,
        alt,
    });
    Some(token)
}

fn push_attachment(
    file: &EmbeddedFile,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    staging_app: Option<&tauri::AppHandle>,
) -> String {
    let name = sanitize_name(file.filename(), "OneNote附件");
    let ext = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    match read_bounded(file.read(), MAX_ATTACHMENT_BYTES) {
        Ok(bytes) => {
            let size = bytes.len();
            let token = format!("ONENOTEATTTOKEN{}END", attachments.len());
            let (staged_sha256, staged_ext, data_base64) = match staging_app
                .and_then(|app| crate::vault::stage_import_bytes(app, &bytes, ext).ok())
            {
                Some((sha, s_ext)) => (Some(sha), Some(s_ext), String::new()),
                None => (None, None, crate::vault::base64_encode(&bytes)),
            };
            attachments.push(OfflineOneNoteAttachment {
                token: Some(token.clone()),
                mime: guess_file_mime(&name).to_string(),
                filename: name,
                data_base64,
                staged_sha256,
                staged_ext,
                size,
            });
            return token;
        }
        Err(ReadBoundedError::TooLarge) => {
            let loc = current_parse_location_suffix();
            push_parse_warning(format!(
                "附件「{name}」体积超过 100 MiB 限制，已降级为文件名文本{loc}"
            ));
        }
        Err(ReadBoundedError::Empty) => {
            let loc = current_parse_location_suffix();
            push_parse_warning(format!(
                "附件「{name}」在 OneNote 源文件中为空或未同步到本地，已降级为文件名文本{loc}"
            ));
        }
        Err(ReadBoundedError::Io(err)) => {
            let loc = current_parse_location_suffix();
            push_parse_warning(format!(
                "附件「{name}」读取失败（{err}），已降级为文件名文本{loc}"
            ));
        }
    }
    format!("<p>📎 {}</p>", escape_html(&name))
}

fn list_kind_of(elem: &OutlineElement) -> Option<&'static str> {
    if elem.list_contents().is_empty() {
        return None;
    }
    let is_ordered = elem.list_contents().iter().any(|l| {
        l.list_format()
            .iter()
            .any(|c| matches!(c, '1' | 'a' | 'A' | 'i' | 'I'))
    });
    Some(if is_ordered { "ol" } else { "ul" })
}

fn render_table(
    table: &Table,
    images: &mut Vec<OfflineOneNoteImage>,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> String {
    let mut out = String::from("<table class=\"inline-table\">");
    if !table.col_widths().is_empty() {
        out.push_str("<colgroup>");
        for w in table.col_widths() {
            let px = (f64::from(*w) * HALF_INCH_TO_PX).round().clamp(36.0, 900.0);
            out.push_str(&format!("<col style=\"width:{px:.0}px\">"));
        }
        out.push_str("</colgroup>");
    }
    out.push_str("<tbody>");
    for row in table.contents() {
        out.push_str("<tr>");
        for cell in row.contents() {
            let mut cell_html =
                render_outline_elements(cell.contents(), images, attachments, img_counter, staging_app);
            if cell_html.trim().is_empty() {
                cell_html.push_str("<br>");
            }
            if let Some(bg) = rgba_to_hex(cell.background_color()) {
                out.push_str(&format!(
                    "<td style=\"background-color:{bg}\">{cell_html}</td>"
                ));
            } else {
                out.push_str(&format!("<td>{cell_html}</td>"));
            }
        }
        out.push_str("</tr>");
    }
    out.push_str("</tbody></table>");
    out
}

fn render_outline_element_inner(
    elem: &OutlineElement,
    images: &mut Vec<OfflineOneNoteImage>,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> String {
    let mut body = String::new();
    for content in elem.contents() {
        match content {
            Content::RichText(rt) => body.push_str(&render_rich_text(rt)),
            Content::Table(tbl) => {
                body.push_str(&render_table(tbl, images, attachments, img_counter, staging_app))
            }
            Content::Image(img) => {
                if let Some(tok) = push_image(img, images, img_counter, staging_app) {
                    body.push_str(&format!("<p>{tok}</p>"));
                }
            }
            Content::EmbeddedFile(file) => {
                body.push_str(&push_attachment(file, attachments, staging_app));
            }
            Content::Ink(ink) => {
                if let Some(tok) = push_ink_svg_as_image(ink, images, img_counter, staging_app) {
                    body.push_str(&format!("<p>{tok}</p>"));
                }
            }
            Content::Unknown => {}
        }
    }

    let children_html =
        render_outline_items(elem.children(), images, attachments, img_counter, staging_app);
    format!("{body}{children_html}")
}

fn render_outline_elements(
    elems: &[OutlineElement],
    images: &mut Vec<OfflineOneNoteImage>,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < elems.len() {
        if let Some(tag) = list_kind_of(&elems[i]) {
            out.push_str(&format!("<{tag}>"));
            while i < elems.len() && list_kind_of(&elems[i]) == Some(tag) {
                let inner = render_outline_element_inner(
                    &elems[i],
                    images,
                    attachments,
                    img_counter,
                    staging_app,
                );
                out.push_str(&format!("<li>{inner}</li>"));
                i += 1;
            }
            out.push_str(&format!("</{tag}>"));
        } else {
            out.push_str(&render_outline_element_inner(
                &elems[i],
                images,
                attachments,
                img_counter,
                staging_app,
            ));
            i += 1;
        }
    }
    out
}

fn render_outline_items(
    items: &[OutlineItem],
    images: &mut Vec<OfflineOneNoteImage>,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < items.len() {
        match &items[i] {
            OutlineItem::Element(elem) => {
                if let Some(tag) = list_kind_of(elem) {
                    out.push_str(&format!("<{tag}>"));
                    while i < items.len() {
                        if let OutlineItem::Element(e) = &items[i] {
                            if list_kind_of(e) == Some(tag) {
                                let inner = render_outline_element_inner(
                                    e,
                                    images,
                                    attachments,
                                    img_counter,
                                    staging_app,
                                );
                                out.push_str(&format!("<li>{inner}</li>"));
                                i += 1;
                                continue;
                            }
                        }
                        break;
                    }
                    out.push_str(&format!("</{tag}>"));
                } else {
                    out.push_str(&render_outline_element_inner(
                        elem,
                        images,
                        attachments,
                        img_counter,
                        staging_app,
                    ));
                    i += 1;
                }
            }
            OutlineItem::Group(group) => {
                out.push_str(&render_outline_items(
                    group.outlines(),
                    images,
                    attachments,
                    img_counter,
                    staging_app,
                ));
                i += 1;
            }
        }
    }
    out
}

fn render_outline(
    outline: &Outline,
    attachments: &mut Vec<OfflineOneNoteAttachment>,
    img_counter: &mut usize,
    staging_app: Option<&tauri::AppHandle>,
) -> Option<OfflineOneNoteBlock> {
    let mut images = Vec::new();
    let html = render_outline_items(outline.items(), &mut images, attachments, img_counter, staging_app);
    if html.trim().is_empty() && images.is_empty() {
        return None;
    }
    let raw_x = f64::from(outline.offset_horizontal().unwrap_or(0.0)) * HALF_INCH_TO_PX;
    let raw_y = f64::from(outline.offset_vertical().unwrap_or(0.0)) * HALF_INCH_TO_PX;
    let raw_w = outline
        .layout_max_width()
        .or_else(|| outline.layout_reserved_width())
        .map(|w| f64::from(w) * HALF_INCH_TO_PX)
        .unwrap_or(620.0);
    Some(OfflineOneNoteBlock {
        x: raw_x,
        y: raw_y,
        width: raw_w.clamp(340.0, 900.0),
        html,
        images,
    })
}

fn convert_page(
    section_name: &str,
    page: &Page,
    staging_app: Option<&tauri::AppHandle>,
) -> OfflineOneNotePage {
    let title = page
        .title_text()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "无标题页面".to_string());
    set_parse_location(format!("分节「{section_name}」/ 页面「{title}」"));
    reset_page_skipped_images();
    let level = page.level().clamp(0, 2) as u8;
    let mut blocks = Vec::new();
    let mut attachments = Vec::new();
    let mut img_counter = 0usize;

    for content in page.contents() {
        match content {
            PageContent::Outline(outline) => {
                if let Some(blk) = render_outline(outline, &mut attachments, &mut img_counter, staging_app) {
                    blocks.push(blk);
                }
            }
            PageContent::Image(img) => {
                let mut images = Vec::new();
                if let Some(tok) = push_image(img, &mut images, &mut img_counter, staging_app) {
                    let raw_x = f64::from(img.offset_horizontal().unwrap_or(0.0)) * HALF_INCH_TO_PX;
                    let raw_y = f64::from(img.offset_vertical().unwrap_or(0.0)) * HALF_INCH_TO_PX;
                    let raw_w = img
                        .picture_width()
                        .map(|w| f64::from(w) * HALF_INCH_TO_PX)
                        .unwrap_or(480.0);
                    blocks.push(OfflineOneNoteBlock {
                        x: raw_x,
                        y: raw_y,
                        width: raw_w.clamp(280.0, 900.0),
                        html: format!("<p>{tok}</p>"),
                        images,
                    });
                }
            }
            PageContent::EmbeddedFile(file) => {
                let _ = push_attachment(file, &mut attachments, staging_app);
            }
            PageContent::Ink(ink) => {
                let mut images = Vec::new();
                if let Some(tok) = push_ink_svg_as_image(ink, &mut images, &mut img_counter, staging_app) {
                    let raw_x = f64::from(ink.offset_horizontal().unwrap_or(0.0)) * HALF_INCH_TO_PX;
                    let raw_y = f64::from(ink.offset_vertical().unwrap_or(0.0)) * HALF_INCH_TO_PX;
                    blocks.push(OfflineOneNoteBlock {
                        x: raw_x,
                        y: raw_y,
                        width: 520.0,
                        html: format!("<p>{tok}</p>"),
                        images,
                    });
                }
            }
            PageContent::Unknown => {}
        }
    }

    // Normalize page coordinates so blocks start neatly at (48, 36)
    if !blocks.is_empty() {
        let min_x = blocks.iter().map(|b| b.x).fold(f64::INFINITY, f64::min);
        let min_y = blocks.iter().map(|b| b.y).fold(f64::INFINITY, f64::min);
        let off_x = if min_x.is_finite() { 48.0 - min_x } else { 0.0 };
        let off_y = if min_y.is_finite() { 36.0 - min_y } else { 0.0 };
        for b in &mut blocks {
            b.x = (b.x + off_x).max(48.0).round();
            b.y = (b.y + off_y).max(36.0).round();
            b.width = b.width.round();
        }
    }

    let created_ts = page.created_time().unix_timestamp();
    let created_at = if created_ts > 0 {
        Some(created_ts * 1000)
    } else {
        None
    };

    flush_page_skipped_images_warning();
    OfflineOneNotePage {
        title,
        level,
        created_at,
        blocks,
        attachments,
    }
}

fn convert_section(
    section: &Section,
    group_prefix: Option<&str>,
    staging_app: Option<&tauri::AppHandle>,
) -> OfflineOneNoteSection {
    let base_name = section.display_name().trim();
    let name = match group_prefix {
        Some(prefix) if !prefix.is_empty() => format!("{prefix} / {base_name}"),
        _ => base_name.to_string(),
    };
    let section_name = if name.is_empty() { "未命名分节".to_string() } else { name };
    let mut pages = Vec::new();
    for series in section.page_series() {
        for page in series.pages() {
            pages.push(convert_page(&section_name, page, staging_app));
        }
    }
    set_parse_location(String::new());
    let page_count = pages.len();
    OfflineOneNoteSection {
        name: section_name,
        page_count,
        pages,
    }
}

fn collect_notebook_entries(
    entries: &[SectionEntry],
    prefix: Option<&str>,
    out: &mut Vec<OfflineOneNoteSection>,
    staging_app: Option<&tauri::AppHandle>,
) {
    for entry in entries {
        match entry {
            SectionEntry::Section(sec) => out.push(convert_section(sec, prefix, staging_app)),
            SectionEntry::SectionGroup(group) => {
                let next_prefix = match prefix {
                    Some(p) if !p.is_empty() => format!("{p} / {}", group.display_name()),
                    _ => group.display_name().to_string(),
                };
                collect_notebook_entries(group.entries(), Some(&next_prefix), out, staging_app);
            }
        }
    }
}

fn should_skip_onenote_dir_name(name: &str) -> bool {
    name.starts_with('.') || name.eq_ignore_ascii_case("OneNote_RecycleBin")
}

fn collect_one_files_recursive(
    dir: &Path,
    root: &Path,
    depth: usize,
    out: &mut Vec<(Option<String>, PathBuf)>,
) {
    if depth > 6 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<std::fs::DirEntry> = rd.flatten().collect();
    entries.sort_by_key(|e| e.path());
    for entry in entries {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let ep = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if ft.is_dir() {
            if should_skip_onenote_dir_name(&name) {
                continue;
            }
            collect_one_files_recursive(&ep, root, depth + 1, out);
        } else if ft.is_file() {
            let is_one = ep
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("one"))
                .unwrap_or(false);
            if is_one {
                let prefix = ep
                    .parent()
                    .and_then(|parent| parent.strip_prefix(root).ok())
                    .map(|rel| {
                        rel.components()
                            .filter_map(|c| c.as_os_str().to_str())
                            .collect::<Vec<_>>()
                            .join(" / ")
                    })
                    .filter(|s| !s.is_empty());
                out.push((prefix, ep));
            }
        }
    }
}

fn friendly_section_error(name: &str, err: impl std::fmt::Display) -> String {
    let msg = err.to_string();
    if msg.to_ascii_lowercase().contains("password") || msg.to_ascii_lowercase().contains("encrypt") {
        format!("分节「{name}」受密码保护，请先在 OneNote 中移除密码后再导入")
    } else {
        format!("分节「{name}」解析失败（可能受密码保护或格式不兼容）：{msg}")
    }
}

#[tauri::command]
pub async fn onenote_parse_offline_source(
    app: tauri::AppHandle,
    path: String,
) -> Result<OfflineOneNoteResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let trimmed = path.trim();
            if trimmed.is_empty() {
                return Err("请先选择 OneNote 离线文件或笔记本文件夹".to_string());
            }
            let p = PathBuf::from(trimmed);
            if !p.exists() {
                return Err("所选文件或文件夹不存在".to_string());
            }

            // Clear stale staging files before parsing a new offline package.
            crate::vault::clear_import_staging_dir(&app);

            let parser = Parser::new();
            let mut sections = Vec::new();
            let mut warnings = Vec::new();
            let source_name = p
                .file_stem()
                .or_else(|| p.file_name())
                .map(|s| s.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "OneNote 导入".to_string());

            if p.is_file() {
                let ext = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                let file_len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                if ext == "one" && file_len > MAX_ONE_FILE_BYTES {
                    return Err("单个 .one 文件超过 512 MiB 安全上限".to_string());
                }
                if ext == "onepkg" && file_len > MAX_ONEPKG_FILE_BYTES {
                    return Err(".onepkg 文件超过 1024 MiB 安全上限".to_string());
                }
                let path_str = p.to_string_lossy().to_string();
                let typed = TypedPath::derive(path_str.as_bytes());
                match ext.as_str() {
                    "onepkg" => {
                        let (extracted, mut pkg_warns) = extract_onepkg_sections_bounded(&app, &p)?;
                        warnings.append(&mut pkg_warns);
                        for (prefix, one_path) in extracted {
                            let label = one_path
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_else(|| "分节".to_string());
                            let one_str = one_path.to_string_lossy().to_string();
                            let _ = drain_parse_warnings();
                            let sec_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                let sec = parser.parse_section(TypedPath::derive(one_str.as_bytes()))?;
                                Ok::<_, onenote_parser::errors::Error>(convert_section(
                                    &sec,
                                    prefix.as_deref(),
                                    Some(&app),
                                ))
                            }));
                            warnings.extend(drain_parse_warnings());
                            match sec_res {
                                Ok(Ok(converted)) => sections.push(converted),
                                Ok(Err(e)) => warnings.push(friendly_section_error(&label, e)),
                                Err(_) => warnings.push(format!(
                                    "分节「{label}」内部二进制结构异常，已跳过以免影响其他分节"
                                )),
                            }
                        }
                    }
                    "onetoc2" => {
                        let _ = drain_parse_warnings();
                        let nb = parser
                            .parse_notebook(typed)
                            .map_err(|e| friendly_section_error(&source_name, e))?;
                        collect_notebook_entries(nb.entries(), None, &mut sections, Some(&app));
                        warnings.extend(drain_parse_warnings());
                    }
                    "one" => {
                        let _ = drain_parse_warnings();
                        let sec = parser
                            .parse_section(typed)
                            .map_err(|e| friendly_section_error(&source_name, e))?;
                        sections.push(convert_section(&sec, None, Some(&app)));
                        warnings.extend(drain_parse_warnings());
                    }
                    _ => {
                        return Err("不支持的文件格式，请选择 .one、.onepkg 或 .onetoc2 文件".to_string());
                    }
                }
            } else if p.is_dir() {
                let entries = std::fs::read_dir(&p).map_err(|e| format!("无法读取目录：{e}"))?;
                let mut toc_file: Option<PathBuf> = None;
                for entry in entries.flatten() {
                    let ep = entry.path();
                    if !ep.is_file() {
                        continue;
                    }
                    let ext = ep
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default();
                    if ext == "onetoc2" && toc_file.is_none() {
                        toc_file = Some(ep);
                        break;
                    }
                }

                if let Some(toc) = toc_file {
                    let toc_str = toc.to_string_lossy().to_string();
                    let toc_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let nb = parser.parse_notebook(TypedPath::derive(toc_str.as_bytes()))?;
                        let mut collected = Vec::new();
                        collect_notebook_entries(nb.entries(), None, &mut collected, Some(&app));
                        Ok::<_, onenote_parser::errors::Error>(collected)
                    }));
                    match toc_res {
                        Ok(Ok(collected)) => sections.extend(collected),
                        Ok(Err(e)) => {
                            warnings.push(format!("目录索引 .onetoc2 解析异常，改为逐个读取分节：{e}"));
                        }
                        Err(_) => {
                            warnings.push("目录索引 .onetoc2 二进制结构异常，改为逐个读取分节".to_string());
                        }
                    }
                }

                if sections.is_empty() {
                    let mut one_files: Vec<(Option<String>, PathBuf)> = Vec::new();
                    collect_one_files_recursive(&p, &p, 0, &mut one_files);
                    one_files.sort_by(|a, b| a.1.cmp(&b.1));
                    for (prefix, one_path) in one_files {
                        let label = one_path
                            .file_stem()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_else(|| "分节".to_string());
                        let file_len = std::fs::metadata(&one_path).map(|m| m.len()).unwrap_or(0);
                        if file_len > MAX_ONE_FILE_BYTES {
                            warnings.push(format!("分节「{label}」超过 512 MiB 上限，已跳过"));
                            continue;
                        }
                        let one_str = one_path.to_string_lossy().to_string();
                        let sec_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let sec = parser.parse_section(TypedPath::derive(one_str.as_bytes()))?;
                            Ok::<_, onenote_parser::errors::Error>(convert_section(
                                &sec,
                                prefix.as_deref(),
                                Some(&app),
                            ))
                        }));
                        match sec_res {
                            Ok(Ok(converted)) => sections.push(converted),
                            Ok(Err(e)) => warnings.push(friendly_section_error(&label, e)),
                            Err(_) => warnings.push(format!(
                                "分节「{label}」内部二进制结构异常，已跳过以免影响其他分节"
                            )),
                        }
                    }
                }
            }

            if sections.is_empty() && warnings.is_empty() {
                return Err("未在所选路径中找到可解析的 OneNote 分节（.one / .onepkg / .onetoc2）".to_string());
            }

            warnings.extend(drain_parse_warnings());
            Ok(OfflineOneNoteResult {
                source_name,
                sections,
                warnings,
            })
        }));

        match outcome {
            Ok(res) => res,
            Err(_) => {
                crate::vault::clear_import_staging_dir(&app);
                Err("OneNote 离线文件内部二进制结构异常，已安全中止解析".to_string())
            }
        }
    })
    .await
    .map_err(|e| format!("OneNote 离线解析后台任务异常：{e}"))?
}

fn sanitize_cab_relative_path(raw: &str) -> Option<(Option<String>, PathBuf)> {
    let mut parts: Vec<String> = Vec::new();
    for seg in raw.split(|c| c == '/' || c == '\\') {
        let trimmed = seg.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        if trimmed == ".." || trimmed.contains(':') || trimmed.contains('\0') {
            return None;
        }
        parts.push(sanitize_name(trimmed, "item"));
    }
    if parts.is_empty() {
        return None;
    }
    let file_name = parts.last()?.clone();
    if !file_name.to_ascii_lowercase().ends_with(".one") {
        return None;
    }
    let prefix = if parts.len() > 1 {
        Some(parts[..parts.len() - 1].join(" / "))
    } else {
        None
    };
    let mut rel = PathBuf::new();
    for p in parts {
        rel.push(p);
    }
    Some((prefix, rel))
}

/// Extract `.one` sections from a `.onepkg` CAB archive with per-file & total disk quota
/// and strict path-traversal protection so each section can be parsed independently.
fn extract_onepkg_sections_bounded(
    app: &tauri::AppHandle,
    pkg_path: &Path,
) -> Result<(Vec<(Option<String>, PathBuf)>, Vec<String>), String> {
    use std::io::Write;
    let file = std::fs::File::open(pkg_path).map_err(|e| format!("打开 .onepkg 文件失败：{e}"))?;
    let mut cabinet = cab::Cabinet::new(file).map_err(|e| format!("解析 .onepkg 压缩包失败：{e}"))?;
    let root = crate::vault::vault_attachments_root(app)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let extract_dir = root.join(".import-staging").join(format!("onepkg-{stamp}"));
    std::fs::create_dir_all(&extract_dir).map_err(|e| format!("无法创建 .onepkg 暂存目录：{e}"))?;

    let mut entry_names: Vec<String> = Vec::new();
    for folder in cabinet.folder_entries() {
        for entry in folder.file_entries() {
            entry_names.push(entry.name().to_string());
        }
    }

    let mut extracted: Vec<(Option<String>, PathBuf)> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut total_written: u64 = 0;

    for name in entry_names {
        let Some((prefix, rel)) = sanitize_cab_relative_path(&name) else {
            continue;
        };
        let out_path = extract_dir.join(&rel);
        if let Some(parent) = out_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut reader = match cabinet.read_file(&name) {
            Ok(r) => r,
            Err(e) => {
                warnings.push(format!("无法从 .onepkg 提取分节「{name}」：{e}"));
                continue;
            }
        };
        let mut out_file = match std::fs::File::create(&out_path) {
            Ok(f) => f,
            Err(e) => {
                warnings.push(format!("无法写入分节暂存文件「{name}」：{e}"));
                continue;
            }
        };
        let mut buf = [0u8; 64 * 1024];
        let mut file_written: u64 = 0;
        let mut overflow = false;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    file_written += n as u64;
                    total_written += n as u64;
                    if file_written > MAX_ONE_FILE_BYTES {
                        warnings.push(format!("分节「{name}」解压体积超过 512 MiB 上限，已跳过"));
                        overflow = true;
                        break;
                    }
                    if total_written > MAX_ONEPKG_EXTRACT_TOTAL_BYTES {
                        let _ = std::fs::remove_file(&out_path);
                        return Err(".onepkg 解压累计体积超过 2 GiB 安全配额，已中止解压".to_string());
                    }
                    if let Err(e) = out_file.write_all(&buf[..n]) {
                        warnings.push(format!("写入分节「{name}」失败：{e}"));
                        overflow = true;
                        break;
                    }
                }
                Err(e) => {
                    warnings.push(format!("解压分节「{name}」失败：{e}"));
                    overflow = true;
                    break;
                }
            }
        }
        drop(out_file);
        if overflow {
            let _ = std::fs::remove_file(&out_path);
        } else {
            extracted.push((prefix, out_path));
        }
    }
    Ok((extracted, warnings))
}

/// Phase 1: Fast scan of an offline OneNote source (`.one`, `.onepkg`, `.onetoc2`, or folder)
/// returning only section stubs without decoding HTML or media into a giant IPC payload.
#[tauri::command]
pub async fn onenote_scan_offline_source(
    app: tauri::AppHandle,
    path: String,
) -> Result<OfflineOneNoteScanManifest, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err("请选择有效的 OneNote 文件或文件夹".to_string());
        }
        let p = PathBuf::from(trimmed);
        if !p.exists() {
            return Err("所选路径不存在".to_string());
        }
        let source_name = p
            .file_stem()
            .or_else(|| p.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "OneNote 离线导入".to_string());

        let mut stubs: Vec<OfflineOneNoteSectionStub> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();

        if p.is_file() {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let file_len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            match ext.as_str() {
                "one" => {
                    if file_len > MAX_ONE_FILE_BYTES {
                        return Err(".one 文件超过 512 MiB 安全上限".to_string());
                    }
                    stubs.push(OfflineOneNoteSectionStub {
                        name: source_name.clone(),
                        file_path: p.to_string_lossy().to_string(),
                        size_bytes: file_len,
                    });
                }
                "onepkg" => {
                    if file_len > MAX_ONEPKG_FILE_BYTES {
                        return Err(".onepkg 文件超过 1024 MiB 安全上限".to_string());
                    }
                    let (extracted, mut pkg_warns) = extract_onepkg_sections_bounded(&app, &p)?;
                    warnings.append(&mut pkg_warns);
                    for (prefix, one_path) in extracted {
                        let stem = one_path
                            .file_stem()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_else(|| "未命名分节".to_string());
                        let name = match prefix {
                            Some(pref) if !pref.is_empty() => format!("{pref} / {stem}"),
                            _ => stem,
                        };
                        let sz = std::fs::metadata(&one_path).map(|m| m.len()).unwrap_or(0);
                        stubs.push(OfflineOneNoteSectionStub {
                            name,
                            file_path: one_path.to_string_lossy().to_string(),
                            size_bytes: sz,
                        });
                    }
                }
                "onetoc2" => {
                    if let Some(parent) = p.parent() {
                        let mut one_files = Vec::new();
                        collect_one_files_recursive(parent, parent, 0, &mut one_files);
                        one_files.sort_by(|a, b| a.1.cmp(&b.1));
                        for (prefix, one_path) in one_files {
                            let stem = one_path
                                .file_stem()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_else(|| "未命名分节".to_string());
                            let name = match prefix {
                                Some(pref) if !pref.is_empty() => format!("{pref} / {stem}"),
                                _ => stem,
                            };
                            let sz = std::fs::metadata(&one_path).map(|m| m.len()).unwrap_or(0);
                            stubs.push(OfflineOneNoteSectionStub {
                                name,
                                file_path: one_path.to_string_lossy().to_string(),
                                size_bytes: sz,
                            });
                        }
                    }
                }
                _ => {
                    return Err("不支持的文件格式，请选择 .one、.onepkg 或 .onetoc2 文件".to_string());
                }
            }
        } else if p.is_dir() {
            let mut one_files = Vec::new();
            collect_one_files_recursive(&p, &p, 0, &mut one_files);
            one_files.sort_by(|a, b| a.1.cmp(&b.1));
            for (prefix, one_path) in one_files {
                let stem = one_path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "未命名分节".to_string());
                let name = match prefix {
                    Some(pref) if !pref.is_empty() => format!("{pref} / {stem}"),
                    _ => stem,
                };
                let sz = std::fs::metadata(&one_path).map(|m| m.len()).unwrap_or(0);
                stubs.push(OfflineOneNoteSectionStub {
                    name,
                    file_path: one_path.to_string_lossy().to_string(),
                    size_bytes: sz,
                });
            }
        }

        if stubs.is_empty() && warnings.is_empty() {
            return Err("未在所选路径中找到可解析的 OneNote 分节（.one / .onepkg / .onetoc2）".to_string());
        }
        Ok(OfflineOneNoteScanManifest {
            source_name,
            sections: stubs,
            warnings,
        })
    })
    .await
    .map_err(|e| format!("OneNote 离线扫描后台任务异常：{e}"))?
}

/// Phase 2: Parse a single `.one` section on demand with `catch_unwind` fault isolation.
#[tauri::command]
pub async fn onenote_parse_offline_section(
    app: tauri::AppHandle,
    file_path: String,
    display_name: Option<String>,
) -> Result<OfflineOneNoteSectionParseResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(file_path.trim());
        if !p.is_file() {
            return Err("分节文件不存在或已被清理，请重新选择文件".to_string());
        }
        let label = display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                p.file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "分节".to_string())
            });
        let file_len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        if file_len > MAX_ONE_FILE_BYTES {
            return Ok(OfflineOneNoteSectionParseResult {
                section: None,
                warnings: vec![format!("分节「{label}」超过 512 MiB 上限，已跳过")],
            });
        }
        let one_str = p.to_string_lossy().to_string();
        let _ = drain_parse_warnings();
        let sec_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let parser = Parser::new();
            let sec = parser.parse_section(TypedPath::derive(one_str.as_bytes()))?;
            let mut converted = convert_section(&sec, None, Some(&app));
            if let Some(custom) = display_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                converted.name = custom.to_string();
            }
            Ok::<_, onenote_parser::errors::Error>(converted)
        }));
        let mut warnings = drain_parse_warnings();
        match sec_res {
            Ok(Ok(section)) => Ok(OfflineOneNoteSectionParseResult {
                section: Some(section),
                warnings,
            }),
            Ok(Err(e)) => {
                warnings.push(friendly_section_error(&label, e));
                Ok(OfflineOneNoteSectionParseResult {
                    section: None,
                    warnings,
                })
            }
            Err(_) => {
                warnings.push(format!(
                    "分节「{label}」内部二进制结构异常，已跳过以免影响其他分节"
                ));
                Ok(OfflineOneNoteSectionParseResult {
                    section: None,
                    warnings,
                })
            }
        }
    })
    .await
    .map_err(|e| format!("OneNote 分节解析后台任务异常：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_math_alphanumerics_and_strips_markers() {
        let mut cursor = 0;
        let out = convert_onenote_math_to_latex("𝑥² + 𝑦² = 𝑟²\u{2062}\u{fddf}\u{fffc}", &[], &mut cursor);
        assert_eq!(out, "x^{2} + y^{2} = r^{2}");
        assert_eq!(strip_non_math_markers("hello\u{fdd0}a\u{fdee}b\u{fdef}\u{fddf}\u{2061}!"), "helloab!");
    }

    #[test]
    fn converts_fraction_radical_superscript_and_nested_objects() {
        let mut cursor = 0;
        let nested = convert_onenote_math_to_latex(
            "x=\u{fdd0}\u{fdd0}a\u{fdee}b\u{fdef}+c\u{fdee}d\u{fdef}",
            &[],
            &mut cursor,
        );
        assert_eq!(nested, "x=\\frac{\\frac{a}{b}+c}{d}");

        assert_eq!(
            format_math_by_spec(MathObjectType::Fraction, None, None, None, None, &["a+1".into(), "b".into()]),
            "\\frac{a+1}{b}"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Superscript, None, None, None, None, &["x".into(), "2".into()]),
            "{x}^{2}"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Subscript, None, None, None, None, &["x".into(), "i".into()]),
            "{x}_{i}"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Radical, None, None, None, None, &["".into(), "x+1".into()]),
            "\\sqrt{x+1}"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Radical, None, None, None, None, &["3".into(), "y".into()]),
            "\\sqrt[3]{y}"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Nary, Some('∑'), None, None, None, &["i=1".into(), "n".into(), "i".into()]),
            "\\sum_{i=1}^{n} i"
        );
        assert_eq!(
            format_math_by_spec(MathObjectType::Matrix, None, None, None, Some(2), &["1".into(), "2".into(), "3".into(), "4".into()]),
            "\\begin{matrix} 1 & 2 \\\\ 3 & 4 \\end{matrix}"
        );

        let greek = normalize_math_text_to_latex("𝛼x+𝛽≤𝛾");
        assert_eq!(greek, "\\alpha x+\\beta\\le\\gamma");
    }

    #[test]
    fn converts_soft_line_breaks_to_br_tags() {
        assert_eq!(escape_html_with_breaks("第一行\n第二行\u{000b}第三行\r\n<b>x</b>"), "第一行<br>第二行<br>第三行<br>&lt;b&gt;x&lt;/b&gt;");
    }

    #[test]
    fn preserves_math_run_superscript_and_subscript() {
        let segs = vec![
            ("𝑥".to_string(), false, false),
            ("2".to_string(), true, false),
            ("+𝑦".to_string(), false, false),
            ("i".to_string(), false, true),
        ];
        let mut cursor = 0;
        assert_eq!(render_math_segments(&segs, &[], &mut cursor), "x^{2}+y_{i}");

        let nested_segs = vec![
            ("\u{fdd0}a\u{fdee}b\u{fdef}".to_string(), false, false),
            ("n".to_string(), true, false),
        ];
        let mut cursor2 = 0;
        assert_eq!(render_math_segments(&nested_segs, &[], &mut cursor2), "\\frac{a}{b}^{n}");
    }

    #[test]
    fn wraps_headings_alignment_and_semantic_tags() {
        assert_eq!(
            wrap_paragraph_html_with_spec("标题内容", Some("h3"), ParagraphAlignment::Center),
            "<h3 style=\"text-align:center\">标题内容</h3>"
        );
        assert_eq!(
            wrap_paragraph_html_with_spec("引用", Some("quote"), ParagraphAlignment::Right),
            "<blockquote><p style=\"text-align:right\">引用</p></blockquote>"
        );
        assert!(semantic_tag_html("important").contains("data-semantic-tag=\"important\""));
        assert!(semantic_tag_html("issue").contains("data-semantic-tag=\"issue\""));
        assert!(semantic_tag_html("definition").contains("data-semantic-tag=\"definition\""));
    }

    #[test]
    fn preserves_tail_run_style_index() {
        let ranges = compute_utf16_run_ranges(10, &[3, 6], 3);
        assert_eq!(ranges, vec![(0, 3, Some(0)), (3, 6, Some(1)), (6, 10, Some(2))]);
        let short_styles = compute_utf16_run_ranges(10, &[4], 1);
        assert_eq!(short_styles, vec![(0, 4, Some(0)), (4, 10, None)]);
    }

    #[test]
    fn skips_onenote_recycle_bin_and_hidden_dirs() {
        assert!(should_skip_onenote_dir_name("OneNote_RecycleBin"));
        assert!(should_skip_onenote_dir_name("onenote_recyclebin"));
        assert!(should_skip_onenote_dir_name(".hidden"));
        assert!(!should_skip_onenote_dir_name("工作笔记"));
    }

    #[test]
    fn read_bounded_distinguishes_empty_too_large_and_io_errors() {
        struct FailReader;
        impl Read for FailReader {
            fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "truncated"))
            }
        }

        let empty = read_bounded(Box::new(std::io::Cursor::new(Vec::<u8>::new())), 1024);
        assert!(matches!(empty, Err(ReadBoundedError::Empty)));

        let too_large = read_bounded(Box::new(std::io::Cursor::new(vec![1u8; 64])), 32);
        assert!(matches!(too_large, Err(ReadBoundedError::TooLarge)));

        let io_err = read_bounded(Box::new(FailReader), 1024);
        assert!(matches!(io_err, Err(ReadBoundedError::Io(_))));

        let ok = read_bounded(Box::new(std::io::Cursor::new(vec![7u8; 16])), 32);
        assert_eq!(ok.ok(), Some(vec![7u8; 16]));
    }
}
