import "@fontsource/bricolage-grotesque/500.css";
import "@fontsource/bricolage-grotesque/700.css";
import "@fontsource/bricolage-grotesque/800.css";
import "@fontsource/dm-mono/500.css";
import "./styles.css";
import { listen } from "@tauri-apps/api/event";
import { Camera, type CameraError, shrink, toJpeg } from "./camera";
import { encodeMp4, mp4Supported } from "./mp4";
import { askPermissions, call, callRaw, fileSrc, inApp, kit, onMobile, permissions, setupChrome, share } from "./native";
import { askIfDue, noteGoodMoment } from "./review";

// ---- Types (mirror the Rust side) ------------------------------------------------------

interface Frame {
  id: string;
  hold: number;
}
interface Film {
  id: string;
  name: string;
  fps: number;
  aspect: "9:16" | "4:5" | "1:1";
  frames: Frame[];
  createdMs: number;
  updatedMs: number;
  audio: { file: string; name: string } | null;
}
interface Summary {
  id: string;
  name: string;
  fps: number;
  aspect: string;
  frames: number;
  seconds: number;
  updatedMs: number;
  first: string | null;
  last: string | null;
}
interface FilmsView {
  films: Summary[];
  filmsDir: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const FPS = [6, 8, 10, 12, 15, 24];
const ASPECT: Record<string, number> = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1 };
const PREFS_KEY = "stopframe.prefs.v1";

let films: FilmsView = { films: [], filmsDir: "" };
let film: Film | null = null;
let selected: string | null = null;
const local = new Map<string, string>(); // frame id → object URL for frames taken this session
const camera = new Camera(document.getElementById("video") as HTMLVideoElement);
let prefs = { onion: 35, grid: true, timer: 0, front: false, steady: true };
try {
  prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
} catch {
  /* defaults */
}
function savePrefs(): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* fine */
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function toast(text: string, ms = 2600): void {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  window.clearTimeout((t as unknown as { _t: number })._t);
  (t as unknown as { _t: number })._t = window.setTimeout(() => (t.hidden = true), ms);
}

function newId(): string {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function thumbUrl(filmId: string, frameId: string): string {
  return local.get(frameId) ?? fileSrc(`${films.filmsDir}/${filmId}/thumbs/${frameId}.jpg`);
}

function frameUrl(filmId: string, frameId: string): string {
  return local.get("full:" + frameId) ?? fileSrc(`${films.filmsDir}/${filmId}/frames/${frameId}.jpg`);
}

function length(f: Film): number {
  return f.frames.reduce((s, x) => s + Math.max(1, x.hold), 0);
}

function secs(f: Film): string {
  return (length(f) / f.fps).toFixed(1);
}

function ago(ms: number): string {
  const s = (Date.now() - ms) / 1000;
  if (s < 90) return "edited now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Intl.DateTimeFormat(navigator.language || "en", { weekday: "short", day: "numeric", month: "short" }).format(new Date(ms));
}

function clock(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

// ---- Films ---------------------------------------------------------------------------------

async function loadFilms(): Promise<void> {
  if (inApp) films = await call<FilmsView>("films");
  renderFilms();
}

function renderFilms(): void {
  const grid = $("film-grid");
  $("films-empty").hidden = films.films.length > 0;
  grid.innerHTML = films.films
    .map(
      (f, i) => `<button class="film ${i === 0 ? "recent" : ""}" data-film="${f.id}">
      <span class="pic">${f.last ? `<img src="${thumbUrl(f.id, f.last)}" alt="" />` : ""}<span class="len">${clock(f.seconds)}</span></span>
      <span class="meta"><b>${esc(f.name)}</b><small>${f.frames} frame${f.frames === 1 ? "" : "s"} · ${ago(f.updatedMs)}</small></span>
    </button>`,
    )
    .join("");
}

function newFilmSheet(): void {
  let aspect: Film["aspect"] = "9:16";
  openSheet(`<div class="head"><h3>New film</h3></div>
    <input id="nf-name" class="field" maxlength="60" placeholder="Name your film" value="My film ${films.films.length + 1}" />
    <div class="srow"><span>Shape</span><div class="pills three" id="nf-aspect">
      <button data-a="9:16" aria-checked="true">9:16</button><button data-a="4:5" aria-checked="false">4:5</button><button data-a="1:1" aria-checked="false">1:1</button>
    </div></div>
    <p>9:16 fills a phone screen and suits Shorts, Reels and TikTok; 1:1 is square.</p>
    <button class="go" id="nf-go">Start shooting</button>`);
  $("nf-aspect").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-a]");
    if (!b) return;
    aspect = b.dataset.a as Film["aspect"];
    $("nf-aspect").querySelectorAll("[data-a]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
  });
  $("nf-go").addEventListener("click", async () => {
    try {
      const f = await call<Film>("create_film", { name: $<HTMLInputElement>("nf-name").value, aspect, fps: 12 });
      closeSheet();
      await openCapture(f);
    } catch (e) {
      toast(String(e));
    }
  });
}

function filmMenu(s: Summary): void {
  openSheet(`<div class="head"><h3>${esc(s.name)}</h3></div>
    <p>${s.frames} frames · ${clock(s.seconds)} at ${s.fps} fps · ${s.aspect}</p>
    <button class="go" id="fm-open">Keep shooting</button>
    <button class="ghost" id="fm-rename">Rename</button>
    <button class="ghost danger" id="fm-delete">Delete film</button>`);
  $("fm-open").addEventListener("click", async () => {
    closeSheet();
    await openCapture(await call<Film>("film", { id: s.id }));
  });
  $("fm-rename").addEventListener("click", () => {
    openSheet(`<div class="head"><h3>Rename</h3></div><input id="rn" class="field" maxlength="60" value="${esc(s.name)}" /><button class="go" id="rn-go">Save</button>`);
    $("rn-go").addEventListener("click", async () => {
      await call("update_film", { id: s.id, patch: { name: $<HTMLInputElement>("rn").value } }).catch((e) => toast(String(e)));
      closeSheet();
      await loadFilms();
    });
  });
  $("fm-delete").addEventListener("click", () => {
    openSheet(`<div class="head"><h3>Delete ${esc(s.name)}?</h3></div><p>All ${s.frames} frames are deleted. Videos you already saved stay in your gallery.</p>
      <button class="go" id="del-go" style="background:#c0392b;color:#fff">Delete</button><button class="ghost" id="del-no">Cancel</button>`);
    $("del-no").addEventListener("click", closeSheet);
    $("del-go").addEventListener("click", async () => {
      await call("delete_film", { id: s.id }).catch((e) => toast(String(e)));
      closeSheet();
      await loadFilms();
    });
  });
}

// ---- Capture --------------------------------------------------------------------------------

function show(screen: "films" | "capture" | "timeline"): void {
  for (const s of ["films", "capture", "timeline"]) $(`screen-${s}`).hidden = s !== screen;
}

async function openCapture(f: Film): Promise<void> {
  film = f;
  show("capture");
  history.pushState({ capture: true }, "");
  layoutViewfinder();
  renderCapture();
  await startCamera();
}

function layoutViewfinder(): void {
  if (!film) return;
  const area = $("vf-area");
  const a = ASPECT[film.aspect];
  const W = area.clientWidth - 20;
  const H = area.clientHeight;
  let w = W;
  let h = W / a;
  if (h > H) {
    h = H;
    w = H * a;
  }
  const vf = $("vf");
  vf.style.width = `${Math.floor(w)}px`;
  vf.style.height = `${Math.floor(h)}px`;
}

function renderCapture(): void {
  if (!film) return;
  const f = film;
  $("cap-name").textContent = f.name;
  $("cap-count").textContent = `Frame ${f.frames.length} · ${secs(f)} s`;
  $("cap-fps").textContent = `${f.fps} fps`;
  $("grid").hidden = !prefs.grid;
  const onion = $<HTMLImageElement>("onion");
  const last = f.frames[f.frames.length - 1];
  if (last && prefs.onion > 0) {
    const src = frameUrl(f.id, last.id);
    if (onion.getAttribute("src") !== src) onion.src = src;
    onion.style.opacity = String(prefs.onion / 100);
    onion.classList.toggle("mirror", camera.front);
    onion.hidden = false;
  } else onion.hidden = true;
  $("chip-onion").textContent = prefs.onion > 0 ? `Onion skin ${prefs.onion}%` : "Onion skin off";
  $<HTMLInputElement>("onion-range").value = String(prefs.onion);
  $("chip-lock").hidden = !camera.locked;
  const strip = $("strip");
  const recent = f.frames.slice(-6);
  strip.innerHTML = recent.length
    ? recent
        .map((x, i) => `<span class="t ${i === recent.length - 1 ? "last" : ""}"><img src="${thumbUrl(f.id, x.id)}" alt="" /><span>${f.frames.length - recent.length + i + 1}</span></span>`)
        .join("") +
      `<span class="next"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></span>`
    : `<span class="hint">Take your first frame. Move things a little between shots.</span>`;
  $<HTMLButtonElement>("btn-undo").disabled = !f.frames.length;
  $<HTMLButtonElement>("btn-play").disabled = f.frames.length < 2;
}

async function startCamera(): Promise<void> {
  const msg = $("cam-msg");
  msg.hidden = true;
  try {
    let p = await permissions();
    if (p.camera !== "granted") p = await askPermissions(["camera"]);
    if (p.camera !== "granted") throw "denied" as CameraError;
    await camera.start(prefs.front);
    renderCapture();
  } catch (e) {
    const err = (typeof e === "string" ? e : "failed") as CameraError;
    $("cam-msg-text").textContent =
      err === "denied"
        ? "Stopframe needs the camera to take your frames. Allow it in the app's settings."
        : err === "busy"
          ? "Another app is using the camera. Close it and try again."
          : err === "missing"
            ? "No camera was found on this device."
            : "The camera didn't start.";
    $("cam-msg-btn").textContent = err === "denied" ? "Open settings" : "Try again";
    $("cam-msg-btn").onclick = () => (err === "denied" ? void kit("open_settings").catch(() => {}) : void startCamera());
    msg.hidden = false;
  }
}

let busy = false;
async function capture(): Promise<void> {
  if (!film || busy) return;
  if (!camera.running) return toast("The camera isn't running");
  busy = true;
  $<HTMLButtonElement>("shutter").disabled = true;
  try {
    if (prefs.timer > 0) {
      const cd = $("countdown");
      cd.hidden = false;
      for (let s = prefs.timer; s > 0; s--) {
        cd.textContent = String(s);
        await new Promise((r) => setTimeout(r, 1000));
      }
      cd.hidden = true;
    }
    const full = camera.grab(ASPECT[film.aspect], 1080);
    const flash = $("flash");
    flash.classList.remove("on");
    void flash.offsetWidth;
    flash.classList.add("on");
    await addCanvasFrame(full);
    if (film.frames.length === 1 && prefs.steady) await camera.lock();
    if (film.frames.length % 24 === 0) noteGoodMoment();
    renderCapture();
  } catch (e) {
    toast(String(e));
  } finally {
    busy = false;
    $<HTMLButtonElement>("shutter").disabled = false;
  }
}

/** Saves a picture as the next frame (full size and a thumbnail). */
async function addCanvasFrame(full: HTMLCanvasElement): Promise<void> {
  if (!film) return;
  const thumb = shrink(full, 200);
  const [fullJpg, thumbJpg] = await Promise.all([toJpeg(full, 0.9), toJpeg(thumb, 0.78)]);
  const id = newId();
  local.set(id, URL.createObjectURL(new Blob([thumbJpg as BlobPart], { type: "image/jpeg" })));
  local.set("full:" + id, URL.createObjectURL(new Blob([fullJpg as BlobPart], { type: "image/jpeg" })));
  film = await callRaw<Film>("add_frame", fullJpg, { "x-film": film.id, "x-frame": id, "x-kind": "full", "x-after": "" });
  await callRaw<Film>("add_frame", thumbJpg, { "x-film": film.id, "x-frame": id, "x-kind": "thumb" });
}

async function undo(): Promise<void> {
  if (!film || !film.frames.length) return;
  const last = film.frames[film.frames.length - 1];
  try {
    film = await call<Film>("delete_frame", { film: film.id, frame: last.id });
    renderCapture();
    toast(`Frame ${film.frames.length + 1} deleted`);
  } catch (e) {
    toast(String(e));
  }
}

// ---- Playback ----------------------------------------------------------------------------------

let playing = 0;
function play(): void {
  if (!film || film.frames.length < 2) return;
  const f = film;
  const img = $<HTMLImageElement>("player");
  const btn = $("btn-play");
  if (playing) return stopPlay();
  const seq: string[] = [];
  for (const x of f.frames) for (let k = 0; k < Math.max(1, x.hold); k++) seq.push(frameUrl(f.id, x.id));
  // Warm the cache so playback doesn't stutter on the first loop.
  seq.forEach((u) => (new Image().src = u));
  let i = 0;
  img.hidden = false;
  btn.classList.add("on");
  const tick = () => {
    img.src = seq[i % seq.length];
    i++;
  };
  tick();
  playing = window.setInterval(tick, 1000 / f.fps);
}

function stopPlay(): void {
  window.clearInterval(playing);
  playing = 0;
  $("player").hidden = true;
  $("btn-play").classList.remove("on");
}

// ---- Timeline --------------------------------------------------------------------------------

function openTimeline(): void {
  if (!film) return;
  stopPlay();
  selected = null;
  show("timeline");
  history.pushState({ timeline: true }, "");
  renderTimeline();
}

function renderTimeline(): void {
  if (!film) return;
  const f = film;
  $("tl-name").textContent = f.name;
  $("tl-count").textContent = `${f.frames.length} frames · ${secs(f)} s at ${f.fps} fps`;
  $("tl-grid").innerHTML = f.frames.length
    ? f.frames
        .map(
          (x, i) => `<button class="tl-frame ${x.id === selected ? "sel" : ""}" data-fr="${x.id}" aria-label="Frame ${i + 1}">
        <img src="${thumbUrl(f.id, x.id)}" alt="" /><span>${i + 1}</span>${x.hold > 1 ? `<b>×${x.hold}</b>` : ""}</button>`,
        )
        .join("")
    : `<p class="sub" style="grid-column:1/-1;text-align:center;padding:40px 0">No frames yet.</p>`;
  const bar = $("tl-bar");
  bar.hidden = !selected;
  const sel = f.frames.find((x) => x.id === selected);
  if (sel) $("tl-hold").textContent = `×${sel.hold}`;
}

async function timelineAction(what: string): Promise<void> {
  if (!film || !selected) return;
  const id = selected;
  try {
    if (what === "left" || what === "right") film = await call<Film>("move_frame", { film: film.id, frame: id, by: what === "left" ? -1 : 1 });
    else if (what === "hold") {
      const cur = film.frames.find((x) => x.id === id)?.hold ?? 1;
      const next = cur >= 6 ? 1 : cur + 1;
      film = await call<Film>("set_hold", { film: film.id, frame: id, hold: next });
    } else if (what === "delete") {
      film = await call<Film>("delete_frame", { film: film.id, frame: id });
      selected = null;
    }
    renderTimeline();
  } catch (e) {
    toast(String(e));
  }
}

// ---- Settings ----------------------------------------------------------------------------------

function settingsSheet(): void {
  if (!film) return;
  const f = film;
  const pill = (group: string, val: string | number, label: string, on: boolean) => `<button data-${group}="${val}" aria-checked="${on}">${label}</button>`;
  openSheet(`<div class="head"><h3>Shooting</h3></div>
    <div class="srow"><span>Speed</span><div class="pills">${FPS.map((x) => pill("fps", x, String(x), x === f.fps)).join("")}</div></div>
    <div class="srow"><span>Timer</span><div class="pills three">${[0, 3, 10].map((x) => pill("timer", x, x ? `${x} s` : "Off", x === prefs.timer)).join("")}</div></div>
    <div class="srow"><span>Grid</span><div class="pills three">${pill("grid", 1, "On", prefs.grid)}${pill("grid", 0, "Off", !prefs.grid)}<span></span></div></div>
    <div class="srow"><span>Camera</span><div class="pills three">${pill("cam", 0, "Back", !prefs.front)}${pill("cam", 1, "Front", prefs.front)}<span></span></div></div>
    <div class="srow"><span>Steady</span><div class="pills three">${pill("steady", 1, "On", prefs.steady)}${pill("steady", 0, "Off", !prefs.steady)}<span></span></div></div>
    <p>Steady holds the camera's exposure and focus after the first frame, so the light doesn't flicker between frames. The shape (${f.aspect}) is set when a film starts.</p>
    <button class="go" id="st-done">Done</button>`);
  const sheet = $("sheet");
  sheet.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b || !film) return;
    if (b.dataset.fps) {
      film = await call<Film>("update_film", { id: film.id, patch: { fps: Number(b.dataset.fps) } });
    } else if (b.dataset.timer) prefs.timer = Number(b.dataset.timer);
    else if (b.dataset.grid) prefs.grid = b.dataset.grid === "1";
    else if (b.dataset.steady) {
      prefs.steady = b.dataset.steady === "1";
      if (!prefs.steady) await camera.unlock();
      else if (film.frames.length) await camera.lock();
    } else if (b.dataset.cam) {
      prefs.front = b.dataset.cam === "1";
      await startCamera();
    } else return;
    savePrefs();
    renderCapture();
    settingsSheet();
  });
  $("st-done").addEventListener("click", closeSheet);
}

// ---- Export ----------------------------------------------------------------------------------

type Format = "mp4" | "gif" | "zip";
let format: Format = mp4Supported() ? "mp4" : "gif";

function exportSheet(): void {
  if (!film) return;
  const f = film;
  if (!f.frames.length) return toast("Take some frames first");
  const label = format === "mp4" ? `Save video · ${secs(f)} s` : format === "gif" ? `Save GIF · ${secs(f)} s` : `Share ${length(f)} frames`;
  openSheet(`<div class="head"><h3>Export “${esc(f.name)}”</h3><span class="tag">No watermark</span></div>
    <div class="formats" role="radiogroup" aria-label="Format">
      <button data-fmt="mp4" aria-checked="${format === "mp4"}">MP4<small>${f.aspect === "1:1" ? "1080 square" : "1080p"}</small></button>
      <button data-fmt="gif" aria-checked="${format === "gif"}">GIF<small>480 loop</small></button>
      <button data-fmt="zip" aria-checked="${format === "zip"}">Frames<small>JPG zip</small></button>
    </div>
    <div class="srow"><span>Speed</span><div class="pills">${FPS.map((x) => `<button data-xfps="${x}" aria-checked="${x === f.fps}">${x}</button>`).join("")}</div></div>
    ${
      format === "mp4"
        ? `<div class="srow"><span>Sound</span><button class="sound" id="x-sound"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg><span>${f.audio ? esc(f.audio.name) : "Add music or voice"}</span>${f.audio ? "<b aria-label='Remove sound'>✕</b>" : ""}</button></div>`
        : ""
    }
    <div id="x-progress" class="bar" hidden><span style="width:0%"></span></div>
    <button class="go" id="x-go">${label}</button>`);
  const sheet = $("sheet");
  sheet.querySelectorAll<HTMLElement>("[data-fmt]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.fmt as Format;
      if (v === "mp4" && !mp4Supported()) return toast("This phone's browser engine can't make MP4 files; GIF works");
      format = v;
      exportSheet();
    }),
  );
  sheet.querySelectorAll<HTMLElement>("[data-xfps]").forEach((b) =>
    b.addEventListener("click", async () => {
      film = await call<Film>("update_film", { id: f.id, patch: { fps: Number(b.dataset.xfps) } });
      renderCapture();
      exportSheet();
    }),
  );
  $("x-sound")?.addEventListener("click", async (e) => {
    if ((e.target as HTMLElement).tagName === "B" && f.audio) {
      film = await call<Film>("remove_audio", { film: f.id });
      return exportSheet();
    }
    const input = $<HTMLInputElement>("audio-input");
    input.value = "";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 40 * 1048576) return toast("That sound file is over 40 MB");
      try {
        film = await callRaw<Film>("set_audio", new Uint8Array(await file.arrayBuffer()), { "x-film": f.id, "x-name": file.name });
        exportSheet();
      } catch (err) {
        toast(String(err));
      }
    };
    input.click();
  });
  $("x-go").addEventListener("click", () => void runExport());
}

function progress(done: number, total: number): void {
  const bar = $("x-progress");
  bar.hidden = false;
  (bar.firstElementChild as HTMLElement).style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
}

async function saveToGallery(path: string, mime: string, name: string): Promise<string> {
  try {
    return (await kit<{ uri: string }>("save_media", { path, mime, name, album: "Stopframe" })).uri;
  } catch (e) {
    if (String(e) === "storage") {
      const p = await askPermissions(["storage"]);
      if (p.storage === "granted") return (await kit<{ uri: string }>("save_media", { path, mime, name, album: "Stopframe" })).uri;
    }
    throw e;
  }
}

async function runExport(): Promise<void> {
  if (!film) return;
  const f = film;
  const go = $<HTMLButtonElement>("x-go");
  go.disabled = true;
  go.textContent = "Making your film…";
  progress(0, 1);
  try {
    let path = "";
    let mime = "";
    let uri = "";
    const stem = f.name.replace(/[^\p{L}\p{N}-]+/gu, "_") || "Stopframe";
    if (format === "mp4") {
      const urls = f.frames.map((x) => frameUrl(f.id, x.id));
      const first = await (await fetch(urls[0])).blob();
      const bmp = await createImageBitmap(first);
      const w = bmp.width;
      const h = bmp.height;
      bmp.close();
      let audio: ArrayBuffer | null = null;
      if (f.audio) audio = await (await fetch(fileSrc(`${films.filmsDir}/${f.id}/${f.audio.file}`))).arrayBuffer().catch(() => null);
      const out = await encodeMp4({ urls, holds: f.frames.map((x) => x.hold), fps: f.fps, width: w, height: h, audio, onProgress: progress });
      if (f.audio && !out.audio) toast("The sound couldn't be added on this phone; the video is silent");
      go.textContent = "Saving…";
      const part = 4 * 1048576;
      for (let i = 0; i < out.bytes.length; i += part) {
        path = await callRaw<string>("export_part", out.bytes.subarray(i, Math.min(out.bytes.length, i + part)), { "x-film": f.id, "x-first": i === 0 ? "1" : "0" });
      }
      mime = "video/mp4";
    } else if (format === "gif") {
      const off = inApp ? await listen<{ done: number; total: number }>("export-progress", (e) => progress(e.payload.done, e.payload.total)) : () => {};
      try {
        path = await call<string>("export_gif", { film: f.id, width: 480 });
      } finally {
        off();
      }
      mime = "image/gif";
    } else {
      path = await call<string>("export_zip", { film: f.id });
      closeSheet();
      if (onMobile) await share([path], "application/zip", f.name);
      return;
    }
    if (onMobile) uri = await saveToGallery(path, mime, `${stem}.${format}`);
    noteGoodMoment(3);
    openSheet(`<div class="head"><h3>Saved to your gallery</h3><span class="tag">${format.toUpperCase()}</span></div>
      <p>“${esc(f.name)}” is in your gallery's Stopframe album${format === "mp4" ? " (Movies)" : ""}.</p>
      <button class="go" id="done-share">Share</button><button class="ghost" id="done-ok">Done</button>`);
    $("done-share").addEventListener("click", () => {
      void kit("share_files", { paths: uri ? [] : [path], uris: uri && !uri.startsWith("file:") ? [uri] : [], mime, title: f.name }).catch(() => share([path], mime, f.name));
    });
    $("done-ok").addEventListener("click", () => {
      closeSheet();
      askIfDue(4);
    });
  } catch (e) {
    go.disabled = false;
    go.textContent = "Try again";
    toast(String(e instanceof Error ? e.message : e), 4200);
  }
}

// ---- Sheets ---------------------------------------------------------------------------------------

function openSheet(html: string): void {
  const s = $("sheet");
  const fresh = s.cloneNode(false) as HTMLElement; // drop listeners from the last sheet
  s.replaceWith(fresh);
  fresh.innerHTML = html;
  fresh.hidden = false;
  $("scrim").hidden = false;
}

function closeSheet(): void {
  $("sheet").hidden = true;
  $("scrim").hidden = true;
  $("sheet").innerHTML = "";
}

// ---- Wiring ---------------------------------------------------------------------------------------

function leaveCapture(): void {
  stopPlay();
  camera.stop();
  film = null;
  show("films");
  void loadFilms();
  askIfDue(5);
}

function wire(): void {
  $("btn-new").addEventListener("click", newFilmSheet);
  $("btn-new-2").addEventListener("click", newFilmSheet);
  $("scrim").addEventListener("click", closeSheet);
  $("cap-back").addEventListener("click", () => history.back());
  $("tl-back").addEventListener("click", () => history.back());
  $("shutter").addEventListener("click", () => void capture());
  $("btn-undo").addEventListener("click", () => void undo());
  $("btn-play").addEventListener("click", play);
  $("player").addEventListener("click", stopPlay);
  $("strip").addEventListener("click", openTimeline);
  $("cap-settings").addEventListener("click", settingsSheet);
  $("cap-fps").addEventListener("click", settingsSheet);
  $("tl-export").addEventListener("click", exportSheet);
  $("chip-onion").addEventListener("click", () => {
    prefs.onion = prefs.onion > 0 ? 0 : 35;
    savePrefs();
    renderCapture();
  });
  $<HTMLInputElement>("onion-range").addEventListener("input", (e) => {
    prefs.onion = Number((e.target as HTMLInputElement).value);
    savePrefs();
    renderCapture();
  });
  $("tl-grid").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-fr]");
    if (!b) return;
    selected = selected === b.dataset.fr ? null : b.dataset.fr!;
    renderTimeline();
  });
  $("tl-bar").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-tl]");
    if (b) void timelineAction(b.dataset.tl!);
  });

  // Films: tap opens, long press for the menu.
  const grid = $("film-grid");
  let timer = 0;
  let long = false;
  grid.addEventListener("pointerdown", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-film]");
    long = false;
    if (b)
      timer = window.setTimeout(() => {
        long = true;
        const s = films.films.find((x) => x.id === b.dataset.film);
        if (s) filmMenu(s);
      }, 520);
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach((ev) => grid.addEventListener(ev, () => window.clearTimeout(timer)));
  grid.addEventListener("contextmenu", (e) => e.preventDefault());
  grid.addEventListener("click", async (e) => {
    if (long) return;
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-film]");
    if (b) await openCapture(await call<Film>("film", { id: b.dataset.film }));
  });

  window.addEventListener("resize", layoutViewfinder);
  document.addEventListener("visibilitychange", () => {
    if (!film || $("screen-capture").hidden) return;
    if (document.visibilityState === "hidden") camera.stop();
    else void startCamera();
  });

  history.replaceState({ root: true }, "");
  window.addEventListener("popstate", () => {
    if (!$("sheet").hidden) {
      closeSheet();
      if (film) history.pushState({}, "");
      return;
    }
    if (!$("screen-timeline").hidden) {
      show("capture");
      renderCapture();
      return;
    }
    if (!$("screen-capture").hidden) leaveCapture();
  });
}

async function start(): Promise<void> {
  wire();
  void setupChrome("#221a38", true);
  await loadFilms();
  // Debug builds only: hooks for the emulator smoke test (scripts/smoke).
  if (import.meta.env.TAURI_ENV_DEBUG === "true") {
    (window as unknown as Record<string, unknown>).__sf = {
      film: () => film,
      capture,
      openTimeline,
      exportAs: async (fmt: Format) => {
        format = fmt;
        exportSheet();
        await runExport();
        return $("sheet").innerText;
      },
      mp4: mp4Supported,
      /** Store screenshots: shows a still picture where the live camera would be (the emulator's camera is a test pattern). */
      fakeLive: (url: string) => {
        const video = $("video");
        let img = document.getElementById("fake-live") as HTMLImageElement | null;
        if (!img) {
          img = document.createElement("img");
          img.id = "fake-live";
          img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover";
          video.after(img);
        }
        img.src = url;
        video.style.visibility = "hidden";
        return "ok";
      },
      /** Adds a picture from a URL as the next frame (cropped to the film's shape), for store screenshots. */
      importFrame: async (url: string) => {
        if (!film) return "no film";
        const img = await createImageBitmap(await (await fetch(url)).blob());
        const ratio = ASPECT[film.aspect];
        let w = img.width;
        let h = Math.round(w / ratio);
        if (h > img.height) {
          h = img.height;
          w = Math.round(h * ratio);
        }
        const c = document.createElement("canvas");
        c.width = 1080;
        c.height = Math.round(1080 / ratio);
        c.getContext("2d")!.drawImage(img, (img.width - w) / 2, (img.height - h) / 2, w, h, 0, 0, c.width, c.height);
        await addCanvasFrame(c);
        renderCapture();
        return film.frames.length;
      },
    };
  }
}

void start();
