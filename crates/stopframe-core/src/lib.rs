//! Stopframe's engine: films (frames in order, holds, speed, shape, soundtrack) and the
//! exports done on the Rust side (animated GIF, ZIP of frames).

pub mod export;
pub mod film;

pub use film::{Audio, Film, Frame, FPS_CHOICES};
