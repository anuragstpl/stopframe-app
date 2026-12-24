//! A film: its frames in order, speed, shape, and an optional soundtrack.
//!
//! Each film lives in its own folder:
//! `film.json`, `frames/<id>.jpg` (full size), `thumbs/<id>.jpg` (small), `audio.<ext>`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FPS_CHOICES: [u32; 6] = [6, 8, 10, 12, 15, 24];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Frame {
    /// File stem in `frames/` and `thumbs/`.
    pub id: String,
    /// How many film frames this picture is shown for (1 normally; more to hold a pose).
    pub hold: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Audio {
    /// File name inside the film's folder.
    pub file: String,
    /// The name the person picked it by.
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Film {
    pub id: String,
    pub name: String,
    pub fps: u32,
    /// "9:16", "4:5" or "1:1".
    pub aspect: String,
    pub frames: Vec<Frame>,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub audio: Option<Audio>,
}

impl Default for Film {
    fn default() -> Self {
        Film { id: String::new(), name: "My film".into(), fps: 12, aspect: "9:16".into(), frames: vec![], created_ms: 0, updated_ms: 0, audio: None }
    }
}

impl Film {
    pub fn new(id: &str, name: &str, aspect: &str, fps: u32, now_ms: i64) -> Film {
        let mut f = Film { id: id.into(), created_ms: now_ms, updated_ms: now_ms, ..Default::default() };
        f.rename(name);
        f.set_aspect(aspect);
        f.set_fps(fps);
        f
    }

    pub fn rename(&mut self, name: &str) {
        let n: String = name.trim().chars().take(60).collect();
        if !n.is_empty() {
            self.name = n;
        }
    }

    pub fn set_fps(&mut self, fps: u32) {
        self.fps = if FPS_CHOICES.contains(&fps) { fps } else { 12 };
    }

    /// The shape can only change before the first frame (frames are cropped to it).
    pub fn set_aspect(&mut self, aspect: &str) -> bool {
        if !self.frames.is_empty() && aspect != self.aspect {
            return false;
        }
        self.aspect = if ["9:16", "4:5", "1:1"].contains(&aspect) { aspect.into() } else { "9:16".into() };
        true
    }

    /// Film frames in total (holds counted).
    pub fn length(&self) -> u32 {
        self.frames.iter().map(|f| f.hold.max(1)).sum()
    }

    pub fn seconds(&self) -> f64 {
        self.length() as f64 / self.fps.max(1) as f64
    }

    /// Adds a frame after position `at` (or at the end).
    pub fn insert(&mut self, id: &str, at: Option<usize>, now_ms: i64) {
        let f = Frame { id: id.into(), hold: 1 };
        match at {
            Some(i) if i < self.frames.len() => self.frames.insert(i + 1, f),
            _ => self.frames.push(f),
        }
        self.updated_ms = now_ms;
    }

    pub fn remove(&mut self, id: &str, now_ms: i64) -> bool {
        let before = self.frames.len();
        self.frames.retain(|f| f.id != id);
        self.updated_ms = now_ms;
        before != self.frames.len()
    }

    pub fn move_frame(&mut self, id: &str, by: i32, now_ms: i64) {
        if let Some(i) = self.frames.iter().position(|f| f.id == id) {
            let j = i as i64 + by as i64;
            if j >= 0 && (j as usize) < self.frames.len() {
                self.frames.swap(i, j as usize);
                self.updated_ms = now_ms;
            }
        }
    }

    pub fn set_hold(&mut self, id: &str, hold: u32, now_ms: i64) {
        if let Some(f) = self.frames.iter_mut().find(|f| f.id == id) {
            f.hold = hold.clamp(1, 48);
            self.updated_ms = now_ms;
        }
    }

    /// Picture files in play order, each repeated for its hold.
    pub fn play_order(&self, dir: &Path) -> Vec<PathBuf> {
        self.frames
            .iter()
            .flat_map(|f| std::iter::repeat(dir.join("frames").join(format!("{}.jpg", f.id))).take(f.hold.max(1) as usize))
            .collect()
    }

    pub fn load(dir: &Path) -> Option<Film> {
        std::fs::read(dir.join("film.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let tmp = dir.join("film.tmp");
        std::fs::write(&tmp, serde_json::to_vec(self)?)?;
        std::fs::rename(tmp, dir.join("film.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_and_length() {
        let mut f = Film::new("f1", "  Rocket Cat ", "4:5", 12, 1);
        assert_eq!((f.name.as_str(), f.aspect.as_str(), f.fps), ("Rocket Cat", "4:5", 12));
        f.insert("a", None, 2);
        f.insert("c", None, 3);
        f.insert("b", Some(0), 4);
        let ids: Vec<_> = f.frames.iter().map(|x| x.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        f.set_hold("b", 3, 5);
        assert_eq!(f.length(), 5);
        assert!((f.seconds() - 5.0 / 12.0).abs() < 1e-9);
        assert_eq!(f.play_order(Path::new("/x")).len(), 5);
        f.move_frame("c", -1, 6);
        assert_eq!(f.frames[1].id, "c");
        f.move_frame("a", -1, 7);
        assert_eq!(f.frames[0].id, "a");
        assert!(f.remove("a", 8));
        assert!(!f.set_aspect("1:1"), "shape is fixed once there are frames");
        f.set_fps(7);
        assert_eq!(f.fps, 12);
        f.set_fps(24);
        assert_eq!(f.fps, 24);
    }

    #[test]
    fn save_load() {
        let d = std::env::temp_dir().join(format!("stopframe-film-{}", std::process::id()));
        let mut f = Film::new("f", "x", "1:1", 15, 1);
        f.insert("a", None, 2);
        f.audio = Some(Audio { file: "audio.m4a".into(), name: "song.m4a".into() });
        f.save(&d).unwrap();
        assert_eq!(Film::load(&d), Some(f));
        let _ = std::fs::remove_dir_all(d);
    }
}
