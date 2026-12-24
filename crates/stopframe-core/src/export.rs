//! Exports done in Rust: an animated GIF, and a ZIP of the frames. (MP4 is encoded by the
//! screens with the phone's own video encoder.)

use crate::film::Film;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

/// An animated GIF of the film, `width` pixels wide, looping. Calls `progress(done, total)`.
pub fn gif(film: &Film, dir: &Path, out: &Path, width: u32, mut progress: impl FnMut(usize, usize)) -> Result<(), String> {
    let order = film.play_order(dir);
    if order.is_empty() {
        return Err("Take at least one frame first".into());
    }
    // A GIF frame delay is in hundredths of a second; holds are merged into one longer frame.
    let mut frames: Vec<(std::path::PathBuf, u32)> = Vec::new();
    for f in &film.frames {
        frames.push((dir.join("frames").join(format!("{}.jpg", f.id)), f.hold.max(1)));
    }
    let fps = film.fps.max(1) as f64;
    let first = image::open(&frames[0].0).map_err(|e| format!("Could not read a frame: {e}"))?;
    let w = width.min(first.width()).max(16);
    let h = ((first.height() as u64 * w as u64) / first.width().max(1) as u64).max(16) as u32;
    let file = BufWriter::new(File::create(out).map_err(|e| e.to_string())?);
    let mut enc = gif::Encoder::new(file, w as u16, h as u16, &[]).map_err(|e| e.to_string())?;
    enc.set_repeat(gif::Repeat::Infinite).map_err(|e| e.to_string())?;
    let total = frames.len();
    let mut carry = 0.0f64;
    for (i, (path, hold)) in frames.iter().enumerate() {
        let img = if i == 0 { first.clone() } else { image::open(path).map_err(|e| format!("Could not read a frame: {e}"))? };
        let rgba = img.resize_exact(w, h, image::imageops::FilterType::Triangle).to_rgba8();
        let mut pixels = rgba.into_raw();
        let mut frame = gif::Frame::from_rgba_speed(w as u16, h as u16, &mut pixels, 10);
        // Spread rounding over the film so the total length stays right.
        let exact = *hold as f64 * 100.0 / fps + carry;
        let delay = exact.round().max(2.0);
        carry = exact - delay;
        frame.delay = delay as u16;
        enc.write_frame(&frame).map_err(|e| e.to_string())?;
        progress(i + 1, total);
    }
    Ok(())
}

/// A ZIP of the frames as numbered JPEGs (holds written out), for editing elsewhere.
pub fn frames_zip(film: &Film, dir: &Path, out: &Path) -> Result<usize, String> {
    let order = film.play_order(dir);
    if order.is_empty() {
        return Err("Take at least one frame first".into());
    }
    let mut z = zip::ZipWriter::new(BufWriter::new(File::create(out).map_err(|e| e.to_string())?));
    // JPEGs are already compressed: store them.
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let stem: String = film.name.chars().map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).collect();
    for (i, p) in order.iter().enumerate() {
        let bytes = std::fs::read(p).map_err(|e| format!("Could not read a frame: {e}"))?;
        z.start_file(format!("{stem}/{stem}_{:04}.jpg", i + 1), opts).map_err(|e| e.to_string())?;
        z.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    z.finish().map_err(|e| e.to_string())?;
    Ok(order.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn film_with_frames(name: &str) -> (Film, std::path::PathBuf) {
        let d = std::env::temp_dir().join(format!("stopframe-export-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("frames")).unwrap();
        let mut f = Film::new("f", "Rocket Cat!", "9:16", 12, 1);
        for (i, c) in [[200u8, 30, 30], [30, 200, 30], [30, 30, 200]].iter().enumerate() {
            let img = image::RgbImage::from_pixel(270, 480, image::Rgb(*c));
            img.save(d.join("frames").join(format!("p{i}.jpg"))).unwrap();
            f.insert(&format!("p{i}"), None, 1);
        }
        f.set_hold("p1", 2, 2);
        (f, d)
    }

    #[test]
    fn gif_export() {
        let (f, d) = film_with_frames("gif");
        let out = d.join("out.gif");
        let mut calls = 0;
        gif(&f, &d, &out, 120, |_, _| calls += 1).unwrap();
        assert_eq!(calls, 3);
        let mut opts = gif::DecodeOptions::new();
        opts.set_color_output(gif::ColorOutput::RGBA);
        let mut dec = opts.read_info(File::open(&out).unwrap()).unwrap();
        assert_eq!((dec.width(), dec.height()), (120, 213));
        let mut delays = vec![];
        while let Some(fr) = dec.read_next_frame().unwrap() {
            delays.push(fr.delay);
        }
        assert_eq!(delays.len(), 3);
        // 4 film frames at 12 fps = 33 hundredths in total (the hold is one long frame).
        assert_eq!(delays.iter().map(|d| *d as u32).sum::<u32>(), 33);
        assert!(delays[1] > delays[0]);
    }

    #[test]
    fn zip_export() {
        let (f, d) = film_with_frames("zip");
        let out = d.join("frames.zip");
        assert_eq!(frames_zip(&f, &d, &out).unwrap(), 4);
        let z = zip::ZipArchive::new(File::open(&out).unwrap()).unwrap();
        assert_eq!(z.len(), 4);
        assert!(z.file_names().any(|n| n == "Rocket_Cat_/Rocket_Cat__0004.jpg"));
    }

    #[test]
    fn empty_film() {
        let d = std::env::temp_dir();
        let f = Film::new("e", "e", "1:1", 12, 1);
        assert!(gif(&f, &d, &d.join("x.gif"), 100, |_, _| {}).is_err());
        assert!(frames_zip(&f, &d, &d.join("x.zip")).is_err());
    }
}
