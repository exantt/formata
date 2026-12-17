use std::io::Cursor;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::{
    codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, GenericImageView, ImageFormat,
    RgbImage, RgbaImage,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImageConvertOptions {
    pub quality: Option<u8>,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub svg_scale: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct PreparedPdfImage {
    pub bytes: Vec<u8>,
    pub format: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedPdfImageBase64 {
    pub data_base64: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
}

impl From<PreparedPdfImage> for PreparedPdfImageBase64 {
    fn from(value: PreparedPdfImage) -> Self {
        Self {
            data_base64: BASE64.encode(&value.bytes),
            format: value.format,
            width: value.width,
            height: value.height,
        }
    }
}

pub fn normalize_ext(ext: &str) -> String {
    match ext.trim().trim_start_matches('.').to_lowercase().as_str() {
        "jpeg" => "jpg".to_string(),
        "tif" => "tiff".to_string(),
        other => other.to_string(),
    }
}

pub fn decode_image_bytes(bytes: &[u8], ext: &str, svg_scale: f32) -> Result<DynamicImage, String> {
    let norm = normalize_ext(ext);
    if norm == "svg" {
        return render_svg_to_image(bytes, svg_scale);
    }

    if let Ok(img) = image::load_from_memory(bytes) {
        return Ok(img);
    }

    let hint = match norm.as_str() {
        "jpg" => Some(ImageFormat::Jpeg),
        "png" => Some(ImageFormat::Png),
        "webp" => Some(ImageFormat::WebP),
        "bmp" => Some(ImageFormat::Bmp),
        "ico" => Some(ImageFormat::Ico),
        "gif" => Some(ImageFormat::Gif),
        "tiff" => Some(ImageFormat::Tiff),
        _ => None,
    };

    if let Some(fmt) = hint {
        return image::load_from_memory_with_format(bytes, fmt)
            .map_err(|e| format!("Не удалось декодировать изображение ({norm}): {e}"));
    }

    Err(format!("Неподдерживаемый формат изображения: {norm}"))
}

fn render_svg_to_image(bytes: &[u8], svg_scale: f32) -> Result<DynamicImage, String> {
    let opts = resvg::usvg::Options::default();
    let tree = resvg::usvg::Tree::from_data(bytes, &opts)
        .map_err(|e| format!("Ошибка разбора SVG: {e}"))?;

    let svg_size = tree.size();
    let base_w = svg_size.width().max(1.0);
    let base_h = svg_size.height().max(1.0);
    let scale = svg_scale.clamp(0.25, 16.0);

    let mut target_w = (base_w * scale).round().max(1.0);
    let mut target_h = (base_h * scale).round().max(1.0);
    let max_dim = 8192.0_f32;
    if target_w > max_dim || target_h > max_dim {
        let clamp_ratio = (max_dim / target_w).min(max_dim / target_h);
        target_w = (target_w * clamp_ratio).round().max(1.0);
        target_h = (target_h * clamp_ratio).round().max(1.0);
    }

    let w_u32 = target_w as u32;
    let h_u32 = target_h as u32;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w_u32, h_u32)
        .ok_or_else(|| "Не удалось выделить буфер для рендера SVG".to_string())?;

    let sx = target_w / base_w;
    let sy = target_h / base_h;
    let transform = resvg::tiny_skia::Transform::from_scale(sx, sy);
    resvg::render(&tree, transform, &mut pixmap.as_mut());

    let raw_premul = pixmap.data();
    let mut unpremul = Vec::with_capacity(raw_premul.len());
    for chunk in raw_premul.chunks_exact(4) {
        let a = chunk[3];
        if a == 0 {
            unpremul.extend_from_slice(&[0, 0, 0, 0]);
        } else if a == 255 {
            unpremul.extend_from_slice(chunk);
        } else {
            let a16 = a as u16;
            let unp = |c: u8| -> u8 {
                let v = (c as u16 * 255 + a16 / 2) / a16;
                v.min(255) as u8
            };
            unpremul.push(unp(chunk[0]));
            unpremul.push(unp(chunk[1]));
            unpremul.push(unp(chunk[2]));
            unpremul.push(a);
        }
    }

    let rgba = RgbaImage::from_raw(w_u32, h_u32, unpremul)
        .ok_or_else(|| "Ошибка формирования RGBA буфера из SVG".to_string())?;
    Ok(DynamicImage::ImageRgba8(rgba))
}

fn flatten_alpha_on_white(img: &DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb_bytes = Vec::with_capacity((w * h * 3) as usize);
    for px in rgba.pixels() {
        let [r, g, b, a] = px.0;
        if a == 255 {
            rgb_bytes.push(r);
            rgb_bytes.push(g);
            rgb_bytes.push(b);
        } else if a == 0 {
            rgb_bytes.push(255);
            rgb_bytes.push(255);
            rgb_bytes.push(255);
        } else {
            let a16 = a as u16;
            let inv = 255 - a16;
            let blend = |c: u8| -> u8 { ((c as u16 * a16 + 255 * inv + 127) / 255) as u8 };
            rgb_bytes.push(blend(r));
            rgb_bytes.push(blend(g));
            rgb_bytes.push(blend(b));
        }
    }
    RgbImage::from_raw(w, h, rgb_bytes).expect("valid RGB buffer dimensions")
}

fn apply_resize_if_needed(img: DynamicImage, opts: &ImageConvertOptions) -> DynamicImage {
    let (w, h) = img.dimensions();
    let max_w = opts.max_width.filter(|&v| v > 0);
    let max_h = opts.max_height.filter(|&v| v > 0);

    match (max_w, max_h) {
        (None, None) => img,
        _ => {
            let limit_w = max_w.unwrap_or(u32::MAX);
            let limit_h = max_h.unwrap_or(u32::MAX);
            if w <= limit_w && h <= limit_h {
                img
            } else {
                img.resize(limit_w, limit_h, FilterType::Lanczos3)
            }
        }
    }
}

pub fn encode_image_bytes(
    img: &DynamicImage,
    target_ext: &str,
    opts: &ImageConvertOptions,
) -> Result<Vec<u8>, String> {
    let norm = normalize_ext(target_ext);
    let resized = apply_resize_if_needed(img.clone(), opts);
    let mut buf: Vec<u8> = Vec::new();

    match norm.as_str() {
        "jpg" => {
            let quality = opts.quality.unwrap_or(88).clamp(10, 100);
            let rgb = flatten_alpha_on_white(&resized);
            let mut encoder = JpegEncoder::new_with_quality(&mut buf, quality);
            encoder
                .encode_image(&rgb)
                .map_err(|e| format!("Ошибка кодирования JPG: {e}"))?;
        }
        "bmp" => {
            let rgb = flatten_alpha_on_white(&resized);
            DynamicImage::ImageRgb8(rgb)
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::Bmp)
                .map_err(|e| format!("Ошибка кодирования BMP: {e}"))?;
        }
        "png" => {
            resized
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
                .map_err(|e| format!("Ошибка кодирования PNG: {e}"))?;
        }
        "webp" => {
            resized
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::WebP)
                .map_err(|e| format!("Ошибка кодирования WEBP: {e}"))?;
        }
        "ico" => {
            let (w, h) = resized.dimensions();
            let ico_img = if w > 256 || h > 256 {
                resized.resize(256, 256, FilterType::Lanczos3)
            } else {
                resized
            };
            ico_img
                .write_to(&mut Cursor::new(&mut buf), ImageFormat::Ico)
                .map_err(|e| format!("Ошибка кодирования ICO: {e}"))?;
        }
        _ => return Err(format!("Неподдерживаемый целевой формат изображения: {norm}")),
    }

    Ok(buf)
}

pub fn convert_image_bytes(
    bytes: &[u8],
    source_ext: &str,
    target_ext: &str,
    opts: &ImageConvertOptions,
) -> Result<Vec<u8>, String> {
    let svg_scale = opts.svg_scale.unwrap_or(2.0);
    let img = decode_image_bytes(bytes, source_ext, svg_scale)?;
    encode_image_bytes(&img, target_ext, opts)
}

pub fn prepare_image_for_pdf(
    bytes: &[u8],
    source_ext: &str,
    svg_scale: f32,
) -> Result<PreparedPdfImage, String> {
    let norm = normalize_ext(source_ext);
    let img = decode_image_bytes(bytes, &norm, svg_scale)?;
    let (width, height) = img.dimensions();

    if norm == "jpg" || norm == "png" {
        return Ok(PreparedPdfImage {
            bytes: bytes.to_vec(),
            format: if norm == "jpg" {
                "jpeg".to_string()
            } else {
                "png".to_string()
            },
            width,
            height,
        });
    }

    let png_bytes = encode_image_bytes(&img, "png", &ImageConvertOptions::default())?;
    Ok(PreparedPdfImage {
        bytes: png_bytes,
        format: "png".to_string(),
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    fn make_test_rgba_png(width: u32, height: u32) -> Vec<u8> {
        let mut img = RgbaImage::new(width, height);
        for (x, y, px) in img.enumerate_pixels_mut() {
            let alpha = if x < width / 2 { 128 } else { 255 };
            *px = Rgba([(x % 255) as u8, (y % 255) as u8, 90, alpha]);
        }
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .expect("encode test png");
        out
    }

    #[test]
    fn converts_png_to_jpg_with_alpha_flattening() {
        let png = make_test_rgba_png(64, 48);
        let jpg = convert_image_bytes(
            &png,
            "png",
            "jpg",
            &ImageConvertOptions {
                quality: Some(90),
                ..Default::default()
            },
        )
        .expect("png to jpg");
        assert!(jpg.starts_with(&[0xFF, 0xD8, 0xFF]));
        let decoded = decode_image_bytes(&jpg, "jpg", 1.0).expect("decode jpg");
        assert_eq!(decoded.dimensions(), (64, 48));
    }

    #[test]
    fn converts_png_to_webp_and_bmp() {
        let png = make_test_rgba_png(40, 30);
        let webp =
            convert_image_bytes(&png, "png", "webp", &ImageConvertOptions::default())
                .expect("png to webp");
        assert_eq!(&webp[0..4], b"RIFF");
        assert_eq!(&webp[8..12], b"WEBP");

        let bmp = convert_image_bytes(&png, "png", "bmp", &ImageConvertOptions::default())
            .expect("png to bmp");
        assert_eq!(&bmp[0..2], b"BM");
    }

    #[test]
    fn converts_large_png_to_ico_with_auto_resize() {
        let png = make_test_rgba_png(512, 320);
        let ico = convert_image_bytes(&png, "png", "ico", &ImageConvertOptions::default())
            .expect("png to ico");
        let decoded = decode_image_bytes(&ico, "ico", 1.0).expect("decode ico");
        let (w, h) = decoded.dimensions();
        assert!(w <= 256 && h <= 256);
    }

    #[test]
    fn converts_svg_to_png_with_scale() {
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="50" height="40"><rect width="50" height="40" fill="#E06D3B"/></svg>"##;
        let png = convert_image_bytes(
            svg,
            "svg",
            "png",
            &ImageConvertOptions {
                svg_scale: Some(2.0),
                ..Default::default()
            },
        )
        .expect("svg to png");
        let decoded = decode_image_bytes(&png, "png", 1.0).expect("decode svg output");
        assert_eq!(decoded.dimensions(), (100, 80));
    }

    #[test]
    fn converts_jpg_to_png_and_prepares_webp_for_pdf() {
        let png = make_test_rgba_png(32, 32);
        let jpg = convert_image_bytes(&png, "png", "jpg", &ImageConvertOptions::default())
            .expect("png to jpg");
        let back_png = convert_image_bytes(&jpg, "jpg", "png", &ImageConvertOptions::default())
            .expect("jpg to png");
        assert!(back_png.starts_with(&[0x89, b'P', b'N', b'G']));

        let webp = convert_image_bytes(&png, "png", "webp", &ImageConvertOptions::default())
            .expect("png to webp");
        let prep = prepare_image_for_pdf(&webp, "webp", 2.0).expect("prepare webp for pdf");
        assert_eq!(prep.format, "png");
        assert_eq!((prep.width, prep.height), (32, 32));
    }
}
