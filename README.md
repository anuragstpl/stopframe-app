# Stopframe

A stop-motion animation maker for Android and iOS. Shoot frame by frame with onion skin
(the last frame shown faintly over the live camera), a grid and a timer; the camera's
exposure and focus are held steady after the first frame so the light doesn't flicker.
Play it back at 6 to 24 frames per second, hold or reorder frames on the timeline, then
export an MP4 (with music if you like), a looping GIF or a ZIP of the frames. Free, with
one banner ad, and no watermark on anything you make.

Built with [Tauri 2](https://tauri.app): a Rust core shared by Android and iOS (films,
frames, GIF and ZIP export), and an HTML/TypeScript interface; MP4s are encoded with the
phone's own H.264 encoder through WebCodecs and muxed with mp4-muxer.

## What it fixes

The 1- and 2-star reviews of popular paid stop-motion apps keep coming back to the same
things, so:

- **"Watermark unless you pay"**: there is no watermark, ever.
- **"Export to MP4 is a paid upgrade"**: MP4, GIF and frame exports are all free.
- **"Flickering frames"**: exposure, focus and white balance lock after the first frame.
- **"Lost my project"**: every frame is saved the moment it's taken.

## Layout

| Path | What |
| --- | --- |
| `crates/stopframe-core` | Films, frames and holds, GIF and ZIP export (with tests) |
| `src-tauri` | App commands: films, frames, soundtrack, exports |
| `plugins/mobilekit` | Native bits: camera permission, saving to the gallery, AdMob banner, share sheet, rating prompt (Kotlin + Swift) |
| `src` | Screens: films, capture (`camera.ts`), timeline, export (`mp4.ts`) |
| `branding` | Icon and store graphics |

## Build

```
npm ci
npm run tauri android build -- --aab
```

Tests: `cargo test --manifest-path crates/stopframe-core/Cargo.toml`.

Privacy policy: [PRIVACY.md](PRIVACY.md).
