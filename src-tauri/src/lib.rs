//! Stopframe: the app's commands. Films live in `films/<id>/` (see stopframe-core); the
//! screens run the camera and send each frame here as a JPEG, and encode MP4s with the
//! phone's own video encoder; GIFs and frame archives are made here.

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use stopframe_core::{export, Audio, Film};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};

struct App {
    data: PathBuf,
    cache: PathBuf,
    lock: Mutex<()>,
}

type Res<T> = Result<T, String>;

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    format!("{prefix}{:x}{:x}", now_ms(), N.fetch_add(1, Ordering::Relaxed))
}

fn safe_id(id: &str) -> Res<&str> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err("bad id".into())
    }
}

impl App {
    fn films_dir(&self) -> PathBuf {
        self.data.join("films")
    }
    fn dir(&self, id: &str) -> Res<PathBuf> {
        Ok(self.films_dir().join(safe_id(id)?))
    }
    fn film(&self, id: &str) -> Res<Film> {
        Film::load(&self.dir(id)?).ok_or_else(|| "That film is gone".into())
    }
    fn update(&self, id: &str, f: impl FnOnce(&mut Film, &Path) -> Res<()>) -> Res<Film> {
        let _g = self.lock.lock().unwrap();
        let dir = self.dir(id)?;
        let mut film = Film::load(&dir).ok_or("That film is gone")?;
        f(&mut film, &dir)?;
        film.save(&dir).map_err(|e| format!("Could not save: {e}"))?;
        Ok(film)
    }
    fn export_dir(&self) -> Res<PathBuf> {
        let d = self.cache.join("export");
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        Ok(d)
    }
}

fn body_bytes(request: &Request<'_>) -> Res<Vec<u8>> {
    use base64::Engine;
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        InvokeBody::Json(v) => base64::engine::general_purpose::STANDARD
            .decode(v.get("base64").and_then(|s| s.as_str()).ok_or("expected bytes")?)
            .map_err(|e| e.to_string()),
    }
}

fn header(request: &Request<'_>, name: &str) -> String {
    request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    name: String,
    fps: u32,
    aspect: String,
    frames: usize,
    seconds: f64,
    updated_ms: i64,
    first: Option<String>,
    last: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FilmsView {
    films: Vec<Summary>,
    films_dir: String,
}

#[tauri::command]
fn films(state: State<App>) -> FilmsView {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(state.films_dir()) {
        for e in rd.flatten() {
            if let Some(f) = Film::load(&e.path()) {
                out.push(Summary {
                    seconds: f.seconds(),
                    frames: f.frames.len(),
                    first: f.frames.first().map(|x| x.id.clone()),
                    last: f.frames.last().map(|x| x.id.clone()),
                    id: f.id,
                    name: f.name,
                    fps: f.fps,
                    aspect: f.aspect,
                    updated_ms: f.updated_ms,
                });
            }
        }
    }
    out.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
    FilmsView { films: out, films_dir: state.films_dir().to_string_lossy().into_owned() }
}

#[tauri::command]
fn create_film(state: State<App>, name: String, aspect: String, fps: u32) -> Res<Film> {
    let id = new_id("f");
    let dir = state.films_dir().join(&id);
    std::fs::create_dir_all(dir.join("frames")).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir.join("thumbs")).map_err(|e| e.to_string())?;
    let f = Film::new(&id, &name, &aspect, fps, now_ms());
    f.save(&dir).map_err(|e| e.to_string())?;
    Ok(f)
}

#[tauri::command]
fn film(state: State<App>, id: String) -> Res<Film> {
    state.film(&id)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct FilmPatch {
    name: Option<String>,
    fps: Option<u32>,
    aspect: Option<String>,
}

#[tauri::command]
fn update_film(state: State<App>, id: String, patch: FilmPatch) -> Res<Film> {
    state.update(&id, |f, _| {
        if let Some(n) = patch.name {
            f.rename(&n);
        }
        if let Some(fps) = patch.fps {
            f.set_fps(fps);
        }
        if let Some(a) = patch.aspect {
            if !f.set_aspect(&a) {
                return Err("The shape can't change once there are frames".into());
            }
        }
        f.updated_ms = now_ms();
        Ok(())
    })
}

#[tauri::command]
fn delete_film(state: State<App>, id: String) -> Res<()> {
    let dir = state.dir(&id)?;
    std::fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

/// Saves a frame's picture. Body: JPEG. Headers: `x-film`, `x-frame` (new id from the
/// screens), `x-kind` ("full", which adds it to the film, or "thumb"), `x-after` (index to
/// insert after; empty for the end).
#[tauri::command]
fn add_frame(state: State<App>, request: Request<'_>) -> Res<Film> {
    let bytes = body_bytes(&request)?;
    let film_id = header(&request, "x-film");
    let frame = header(&request, "x-frame");
    let frame = safe_id(&frame)?.to_string();
    let kind = header(&request, "x-kind");
    let after = header(&request, "x-after").parse::<usize>().ok();
    let dir = state.dir(&film_id)?;
    match kind.as_str() {
        "thumb" => {
            std::fs::create_dir_all(dir.join("thumbs")).map_err(|e| e.to_string())?;
            std::fs::write(dir.join("thumbs").join(format!("{frame}.jpg")), bytes).map_err(|e| e.to_string())?;
            state.film(&film_id)
        }
        "full" => {
            std::fs::create_dir_all(dir.join("frames")).map_err(|e| e.to_string())?;
            std::fs::write(dir.join("frames").join(format!("{frame}.jpg")), bytes).map_err(|e| format!("Could not save the frame: {e}"))?;
            state.update(&film_id, |f, _| {
                f.insert(&frame, after, now_ms());
                Ok(())
            })
        }
        _ => Err("unknown kind".into()),
    }
}

#[tauri::command]
fn delete_frame(state: State<App>, film: String, frame: String) -> Res<Film> {
    let frame = safe_id(&frame)?.to_string();
    state.update(&film, |f, dir| {
        f.remove(&frame, now_ms());
        let _ = std::fs::remove_file(dir.join("frames").join(format!("{frame}.jpg")));
        let _ = std::fs::remove_file(dir.join("thumbs").join(format!("{frame}.jpg")));
        Ok(())
    })
}

#[tauri::command]
fn move_frame(state: State<App>, film: String, frame: String, by: i32) -> Res<Film> {
    state.update(&film, |f, _| {
        f.move_frame(&frame, by.signum(), now_ms());
        Ok(())
    })
}

#[tauri::command]
fn set_hold(state: State<App>, film: String, frame: String, hold: u32) -> Res<Film> {
    state.update(&film, |f, _| {
        f.set_hold(&frame, hold, now_ms());
        Ok(())
    })
}

/// A soundtrack for the film. Body: the audio file. Headers: `x-film`, `x-name`.
#[tauri::command]
fn set_audio(state: State<App>, request: Request<'_>) -> Res<Film> {
    let bytes = body_bytes(&request)?;
    let film = header(&request, "x-film");
    let name: String = header(&request, "x-name").chars().take(120).collect();
    let ext = name.rsplit('.').next().filter(|e| e.len() <= 4 && e.chars().all(|c| c.is_ascii_alphanumeric())).unwrap_or("audio").to_ascii_lowercase();
    state.update(&film, |f, dir| {
        if let Some(old) = &f.audio {
            let _ = std::fs::remove_file(dir.join(&old.file));
        }
        let file = format!("audio.{ext}");
        std::fs::write(dir.join(&file), &bytes).map_err(|e| e.to_string())?;
        f.audio = Some(Audio { file, name });
        Ok(())
    })
}

#[tauri::command]
fn remove_audio(state: State<App>, film: String) -> Res<Film> {
    state.update(&film, |f, dir| {
        if let Some(old) = f.audio.take() {
            let _ = std::fs::remove_file(dir.join(old.file));
        }
        Ok(())
    })
}

fn file_stem(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).collect();
    if s.is_empty() {
        "Stopframe".into()
    } else {
        s
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    done: usize,
    total: usize,
}

#[tauri::command]
async fn export_gif(app: AppHandle, film: String, width: u32) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<App>();
        let f = state.film(&film)?;
        let dir = state.dir(&film)?;
        let out = state.export_dir()?.join(format!("{}.gif", file_stem(&f.name)));
        export::gif(&f, &dir, &out, width.clamp(160, 1080), |done, total| {
            let _ = app.emit("export-progress", Progress { done, total });
        })?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_zip(app: AppHandle, film: String) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<App>();
        let f = state.film(&film)?;
        let dir = state.dir(&film)?;
        let out = state.export_dir()?.join(format!("{}-frames.zip", file_stem(&f.name)));
        export::frames_zip(&f, &dir, &out)?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The screens' MP4, sent in parts. Headers: `x-film`, `x-first` ("1" starts the file).
/// Returns the file's path.
#[tauri::command]
fn export_part(state: State<App>, request: Request<'_>) -> Res<String> {
    let bytes = body_bytes(&request)?;
    let film = state.film(&header(&request, "x-film"))?;
    let out = state.export_dir()?.join(format!("{}.mp4", file_stem(&film.name)));
    let first = header(&request, "x-first") == "1";
    let mut f = std::fs::OpenOptions::new().create(true).write(true).append(!first).truncate(first).open(&out).map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().into_owned())
}

fn app_dirs(app: &tauri::App) -> (PathBuf, PathBuf) {
    let p = app.path();
    let data = p.app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("stopframe"));
    let cache = p.app_cache_dir().unwrap_or_else(|_| data.join("cache"));
    (data, cache)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_mobilekit::init())
        .setup(|app| {
            let (data, cache) = app_dirs(app);
            let _ = std::fs::create_dir_all(data.join("films"));
            let _ = std::fs::create_dir_all(&cache);
            // Exports from earlier sessions are no longer needed.
            let _ = std::fs::remove_dir_all(cache.join("export"));
            app.manage(App { data, cache, lock: Mutex::new(()) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            films,
            create_film,
            film,
            update_film,
            delete_film,
            add_frame,
            delete_frame,
            move_frame,
            set_hold,
            set_audio,
            remove_audio,
            export_gif,
            export_zip,
            export_part,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Stopframe");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(file_stem("Rocket Cat!"), "Rocket_Cat_");
        assert!(safe_id(&new_id("f")).is_ok());
        assert!(safe_id("a/b").is_err());
    }
}
