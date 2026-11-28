//! Pixel-based visual regression comparison with ignore regions and diff image output.

use std::fs::File;
use std::io::BufWriter;
use std::path::Path;

use qa_protocol::Region;

#[derive(Debug, Clone, PartialEq)]
pub enum VisualOutcome {
    Matched { diff_percent: f64 },
    Mismatched { diff_percent: f64, reason: String },
    BaselineMissing,
}

#[derive(Debug, thiserror::Error)]
pub enum VisualError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("PNG decode error: {0}")]
    Decode(#[from] png::DecodingError),
    #[error("PNG encode error: {0}")]
    Encode(#[from] png::EncodingError),
}

struct ImageRgba {
    width: u32,
    height: u32,
    data: Vec<u8>,
}

fn read_rgba(path: &Path) -> Result<ImageRgba, VisualError> {
    let mut decoder = png::Decoder::new(std::io::BufReader::new(File::open(path)?));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = decoder.read_info()?;
    let buf_size = reader.output_buffer_size().unwrap_or(0);
    let mut buf = vec![0; buf_size];
    let info = reader.next_frame(&mut buf)?;
    buf.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => buf.as_chunks::<3>().0.iter().flat_map(|c| [c[0], c[1], c[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => {
            buf.as_chunks::<2>().0.iter().flat_map(|c| [c[0], c[0], c[0], c[1]]).collect()
        }
        png::ColorType::Grayscale => buf.into_iter().flat_map(|g| [g, g, g, 255]).collect(),
        png::ColorType::Indexed => buf,
    };
    Ok(ImageRgba { width: info.width, height: info.height, data: rgba })
}

fn write_rgba(path: &Path, width: u32, height: u32, data: &[u8]) -> Result<(), VisualError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let file = File::create(path)?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(data)?;
    Ok(())
}

fn in_ignored(x: u32, y: u32, regions: &[Region]) -> bool {
    let (fx, fy) = (f64::from(x), f64::from(y));
    regions.iter().any(|r| fx >= r.x && fx < r.x + r.width && fy >= r.y && fy < r.y + r.height)
}

/// Compare `actual_path` against `baseline_path` and write a highlight diff PNG to `diff_path`.
pub fn compare_png(
    actual_path: &Path,
    baseline_path: &Path,
    diff_path: &Path,
    threshold_percent: f64,
    ignore_regions: &[Region],
) -> Result<VisualOutcome, VisualError> {
    if !baseline_path.is_file() {
        return Ok(VisualOutcome::BaselineMissing);
    }
    let actual = read_rgba(actual_path)?;
    let baseline = read_rgba(baseline_path)?;

    let w = actual.width.max(baseline.width);
    let h = actual.height.max(baseline.height);
    let mut diff_buf = vec![0_u8; (w as usize) * (h as usize) * 4];
    let mut mismatched: u64 = 0;
    let mut compared: u64 = 0;

    for y in 0..h {
        for x in 0..w {
            let out_idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
            if in_ignored(x, y, ignore_regions) {
                diff_buf[out_idx..out_idx + 4].copy_from_slice(&[120, 120, 120, 90]);
                continue;
            }
            compared += 1;
            let in_a = x < actual.width && y < actual.height;
            let in_b = x < baseline.width && y < baseline.height;
            if !in_a || !in_b {
                mismatched += 1;
                diff_buf[out_idx..out_idx + 4].copy_from_slice(&[255, 40, 140, 255]);
                continue;
            }
            let ia = ((y as usize) * (actual.width as usize) + (x as usize)) * 4;
            let ib = ((y as usize) * (baseline.width as usize) + (x as usize)) * 4;
            let pa = &actual.data[ia..ia + 4];
            let pb = &baseline.data[ib..ib + 4];
            let delta = pa[0]
                .abs_diff(pb[0])
                .max(pa[1].abs_diff(pb[1]))
                .max(pa[2].abs_diff(pb[2]))
                .max(pa[3].abs_diff(pb[3]));
            if delta > 8 {
                mismatched += 1;
                diff_buf[out_idx..out_idx + 4].copy_from_slice(&[255, 40, 140, 255]);
            } else {
                // Dimmed grayscale context so diff highlights stand out clearly.
                let lum = (u16::from(pa[0]) + u16::from(pa[1]) + u16::from(pa[2])) / 6;
                #[allow(clippy::cast_possible_truncation)]
                let g = lum as u8;
                diff_buf[out_idx..out_idx + 4].copy_from_slice(&[g, g, g, 160]);
            }
        }
    }

    #[allow(clippy::cast_precision_loss)]
    let diff_percent =
        if compared == 0 { 0.0 } else { ((mismatched as f64 / compared as f64) * 10_000.0).round() / 100.0 };

    if actual.width != baseline.width || actual.height != baseline.height {
        write_rgba(diff_path, w, h, &diff_buf)?;
        return Ok(VisualOutcome::Mismatched {
            diff_percent,
            reason: format!(
                "Dimensions differ: baseline {}x{}, actual {}x{}",
                baseline.width, baseline.height, actual.width, actual.height
            ),
        });
    }

    if diff_percent > threshold_percent {
        write_rgba(diff_path, w, h, &diff_buf)?;
        return Ok(VisualOutcome::Mismatched {
            diff_percent,
            reason: format!("Visual diff {diff_percent:.2}% exceeded threshold {threshold_percent:.2}%"),
        });
    }

    Ok(VisualOutcome::Matched { diff_percent })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_png(path: &Path, w: u32, h: u32, color: [u8; 4], patch: Option<(u32, u32, [u8; 4])>) {
        let mut data = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                if let Some((px, py, pc)) = patch
                    && x == px
                    && y == py
                {
                    data.extend_from_slice(&pc);
                } else {
                    data.extend_from_slice(&color);
                }
            }
        }
        write_rgba(path, w, h, &data).unwrap();
    }

    #[test]
    fn compares_pngs_with_threshold_and_ignore_regions() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("base.png");
        let act = dir.path().join("act.png");
        let diff = dir.path().join("diff.png");

        make_png(&act, 10, 10, [255, 255, 255, 255], Some((2, 2, [0, 0, 0, 255])));
        assert_eq!(compare_png(&act, &base, &diff, 0.0, &[]).unwrap(), VisualOutcome::BaselineMissing);

        make_png(&base, 10, 10, [255, 255, 255, 255], None);
        // 1 out of 100 pixels = 1.0% diff.
        assert!(matches!(
            compare_png(&act, &base, &diff, 0.5, &[]).unwrap(),
            VisualOutcome::Mismatched { diff_percent, .. } if (diff_percent - 1.0).abs() < 0.01
        ));
        assert!(diff.is_file());

        // Ignoring region covering (2, 2) makes it match 0.0%.
        let reg = Region { x: 1.0, y: 1.0, width: 3.0, height: 3.0 };
        assert_eq!(
            compare_png(&act, &base, &diff, 0.0, &[reg]).unwrap(),
            VisualOutcome::Matched { diff_percent: 0.0 }
        );
    }
}
