use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use tauri::Manager;

use crate::converter::images::{
    convert_image_bytes, normalize_ext, prepare_image_for_pdf, ImageConvertOptions,
    PreparedPdfImageBase64,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertOutput {
    pub output_path: String,
    pub output_name: String,
    pub output_size: u64,
}

fn resolve_output_path(
    source_path: &str,
    target_ext: &str,
    output_dir: Option<&str>,
    overwrite: bool,
    suffix: Option<&str>,
) -> Result<PathBuf, String> {
    let src = Path::new(source_path);
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("converted");

    let target_dir = match output_dir.map(str::trim).filter(|s| !s.is_empty()) {
        Some(dir) => {
            let d = PathBuf::from(dir);
            fs::create_dir_all(&d)
                .map_err(|e| format!("Не удалось создать папку назначения: {e}"))?;
            d
        }
        None => src
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(".")),
    };

    let clean_ext = normalize_ext(target_ext);
    let suf = suffix.unwrap_or("");
    let base_name = format!("{stem}{suf}");

    let first_candidate = target_dir.join(format!("{base_name}.{clean_ext}"));
    if overwrite || !first_candidate.exists() {
        return Ok(first_candidate);
    }

    for idx in 1..10_000 {
        let candidate = target_dir.join(format!("{base_name} ({idx}).{clean_ext}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }

    Err("Не удалось подобрать уникальное имя файла".to_string())
}

#[tauri::command]
pub fn inspect_files(paths: Vec<String>) -> Result<Vec<FileInfo>, String> {
    let mut results = Vec::with_capacity(paths.len());
    for raw in paths {
        let path = Path::new(&raw);
        let meta = fs::metadata(path)
            .map_err(|e| format!("Не удалось прочитать файл {raw}: {e}"))?;
        if !meta.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(normalize_ext)
            .unwrap_or_default();

        results.push(FileInfo {
            path: raw,
            name,
            ext,
            size: meta.len(),
        });
    }
    Ok(results)
}

#[tauri::command]
pub fn read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes =
        fs::read(&path).map_err(|e| format!("Не удалось прочитать файл {path}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn write_converted_file(
    source_path: String,
    target_ext: String,
    bytes: Vec<u8>,
    output_dir: Option<String>,
    overwrite: bool,
    suffix: Option<String>,
) -> Result<ConvertOutput, String> {
    let out_path = resolve_output_path(
        &source_path,
        &target_ext,
        output_dir.as_deref(),
        overwrite,
        suffix.as_deref(),
    )?;

    fs::write(&out_path, &bytes)
        .map_err(|e| format!("Не удалось сохранить файл {}: {e}", out_path.display()))?;

    let output_name = out_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output")
        .to_string();

    Ok(ConvertOutput {
        output_path: out_path.to_string_lossy().to_string(),
        output_name,
        output_size: bytes.len() as u64,
    })
}

fn resolve_default_downloads_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().download_dir() {
        return dir;
    }
    if let Ok(dir) = app.path().document_dir() {
        return dir;
    }
    std::env::temp_dir()
}

fn sanitize_file_stem(file_name: &str) -> String {
    let raw_stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("converted");
    let sanitized: String = raw_stem
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = sanitized.trim().trim_matches('.');
    if trimmed.is_empty() {
        "converted".to_string()
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
pub fn get_default_output_dir(app: tauri::AppHandle) -> Option<String> {
    Some(
        resolve_default_downloads_dir(&app)
            .to_string_lossy()
            .to_string(),
    )
}

#[tauri::command]
pub fn save_converted_bytes(
    app: tauri::AppHandle,
    file_name: String,
    target_ext: String,
    bytes: Vec<u8>,
    output_dir: Option<String>,
    overwrite: bool,
    suffix: Option<String>,
) -> Result<ConvertOutput, String> {
    let target_dir = match output_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(dir) => {
            let d = PathBuf::from(dir);
            fs::create_dir_all(&d)
                .map_err(|e| format!("Не удалось создать папку назначения: {e}"))?;
            d
        }
        None => {
            let d = resolve_default_downloads_dir(&app);
            fs::create_dir_all(&d)
                .map_err(|e| format!("Не удалось создать папку загрузок: {e}"))?;
            d
        }
    };

    let stem = sanitize_file_stem(&file_name);
    let clean_ext = normalize_ext(&target_ext);
    let suf = suffix.as_deref().unwrap_or("");
    let base_name = format!("{stem}{suf}");

    let first_candidate = target_dir.join(format!("{base_name}.{clean_ext}"));
    let out_path = if overwrite || !first_candidate.exists() {
        first_candidate
    } else {
        let mut found = None;
        for idx in 1..10_000 {
            let candidate = target_dir.join(format!("{base_name} ({idx}).{clean_ext}"));
            if !candidate.exists() {
                found = Some(candidate);
                break;
            }
        }
        found.ok_or_else(|| "Не удалось подобрать уникальное имя файла".to_string())?
    };

    fs::write(&out_path, &bytes)
        .map_err(|e| format!("Не удалось сохранить файл {}: {e}", out_path.display()))?;

    let output_name = out_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output")
        .to_string();

    Ok(ConvertOutput {
        output_path: out_path.to_string_lossy().to_string(),
        output_name,
        output_size: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn convert_image_file(
    source_path: String,
    target_ext: String,
    options: ImageConvertOptions,
    output_dir: Option<String>,
    overwrite: bool,
) -> Result<ConvertOutput, String> {
    let src = Path::new(&source_path);
    let source_ext = src
        .extension()
        .and_then(|e| e.to_str())
        .ok_or_else(|| "У исходного файла отсутствует расширение".to_string())?;

    let input_bytes =
        fs::read(src).map_err(|e| format!("Не удалось прочитать изображение: {e}"))?;

    let converted = convert_image_bytes(&input_bytes, source_ext, &target_ext, &options)?;

    write_converted_file(
        source_path,
        target_ext,
        converted,
        output_dir,
        overwrite,
        None,
    )
}

#[tauri::command]
pub fn prepare_image_for_pdf_cmd(
    source_path: String,
    svg_scale: Option<f32>,
) -> Result<PreparedPdfImageBase64, String> {
    let src = Path::new(&source_path);
    let source_ext = src
        .extension()
        .and_then(|e| e.to_str())
        .ok_or_else(|| "У изображения отсутствует расширение".to_string())?;
    let input_bytes =
        fs::read(src).map_err(|e| format!("Не удалось прочитать изображение: {e}"))?;
    let prepared = prepare_image_for_pdf(&input_bytes, source_ext, svg_scale.unwrap_or(2.0))?;
    Ok(prepared.into())
}

#[tauri::command]
pub fn open_output_file(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(format!("Файл не найден: {path}"));
    }
    tauri_plugin_opener::open_path(&path, None::<&str>)
        .map_err(|e| format!("Не удалось открыть файл: {e}"))
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn mime_for_image_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

pub fn resolve_local_asset_to_data_uri(
    source_path: &str,
    asset_ref: &str,
) -> Result<Option<String>, String> {
    let trimmed = asset_ref.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
        || trimmed.starts_with('#')
    {
        return Ok(None);
    }

    let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    let decoded = percent_decode_utf8(without_query);

    let resolved: PathBuf = if let Some(rest) = decoded.strip_prefix("file:///") {
        PathBuf::from(rest)
    } else if let Some(rest) = decoded.strip_prefix("file://") {
        PathBuf::from(rest)
    } else {
        let candidate = Path::new(&decoded);
        if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            let parent = Path::new(source_path)
                .parent()
                .unwrap_or_else(|| Path::new("."));
            parent.join(candidate)
        }
    };

    let meta = match fs::metadata(&resolved) {
        Ok(m) if m.is_file() => m,
        _ => return Ok(None),
    };

    const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;
    if meta.len() > MAX_ASSET_BYTES {
        return Ok(None);
    }

    let ext = resolved.extension().and_then(|e| e.to_str()).unwrap_or("");
    let Some(mime) = mime_for_image_ext(ext) else {
        return Ok(None);
    };

    let bytes =
        fs::read(&resolved).map_err(|e| format!("Не удалось прочитать изображение: {e}"))?;
    Ok(Some(format!("data:{mime};base64,{}", BASE64.encode(&bytes))))
}

#[tauri::command]
pub fn resolve_local_asset_data_uri(
    source_path: String,
    asset_ref: String,
) -> Result<Option<String>, String> {
    resolve_local_asset_to_data_uri(&source_path, &asset_ref)
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| format!("Не удалось открыть Проводник: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Не удалось открыть Finder: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        if let Some(parent) = Path::new(&path).parent() {
            std::process::Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| format!("Не удалось открыть папку: {e}"))?;
        }
        return Ok(());
    }
    #[cfg(target_os = "android")]
    {
        let _ = path;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn resolves_relative_and_percent_encoded_local_images() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("formata_asset_test_{nanos}"));
        let sub = root.join("screenshots");
        fs::create_dir_all(&sub).expect("create temp dir");

        let img1 = sub.join("acilis.png");
        let img2 = sub.join("my shot.png");
        let tiny = [137u8, 80, 78, 71, 13, 10, 26, 10];
        fs::write(&img1, tiny).expect("write acilis.png");
        fs::write(&img2, tiny).expect("write my shot.png");

        let source_md = root.join("README.md");
        fs::write(&source_md, "# test").expect("write README.md");
        let src_str = source_md.to_string_lossy().to_string();

        let res1 = resolve_local_asset_to_data_uri(&src_str, "screenshots/acilis.png")
            .expect("resolve relative")
            .expect("some data uri");
        assert!(res1.starts_with("data:image/png;base64,"));

        let res2 = resolve_local_asset_to_data_uri(&src_str, "./screenshots/my%20shot.png?v=1")
            .expect("resolve percent-encoded")
            .expect("some data uri");
        assert!(res2.starts_with("data:image/png;base64,"));

        let remote = resolve_local_asset_to_data_uri(&src_str, "https://example.com/a.png")
            .expect("ignore remote");
        assert!(remote.is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitizes_remote_file_stems() {
        assert_eq!(sanitize_file_stem("README.md"), "README");
        assert_eq!(sanitize_file_stem("doc:1*2?.md"), "doc_1_2_");
        assert_eq!(sanitize_file_stem("..."), "converted");
    }
}
