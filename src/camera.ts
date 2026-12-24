// The viewfinder (WebView camera stream) and grabbing frames from it.

export type CameraError = "denied" | "missing" | "busy" | "failed";

export class Camera {
  stream: MediaStream | null = null;
  track: MediaStreamTrack | null = null;
  front = false;
  locked = false;

  constructor(public video: HTMLVideoElement) {}

  async start(front: boolean): Promise<void> {
    this.stop();
    this.front = front;
    if (!navigator.mediaDevices?.getUserMedia) throw "missing" as CameraError;
    const base = { facingMode: front ? "user" : { ideal: "environment" } };
    const tries: MediaTrackConstraints[] = [
      { ...base, width: { ideal: 1920 }, height: { ideal: 1080 } },
      { ...base, width: { ideal: 1280 }, height: { ideal: 720 } },
      base,
    ];
    let lastErr: unknown = null;
    for (const video of tries) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        break;
      } catch (e) {
        lastErr = e;
        const name = (e as DOMException)?.name;
        if (name === "NotAllowedError" || name === "SecurityError") throw "denied" as CameraError;
        if (name === "NotFoundError") throw "missing" as CameraError;
        if (name === "NotReadableError") throw "busy" as CameraError;
      }
    }
    if (!this.stream) {
      console.warn("camera", lastErr);
      throw "failed" as CameraError;
    }
    this.track = this.stream.getVideoTracks()[0] ?? null;
    this.locked = false;
    this.video.srcObject = this.stream;
    this.video.classList.toggle("mirror", front);
    await this.video.play().catch(() => {});
    await new Promise<void>((resolve) => {
      if (this.video.videoWidth > 0) return resolve();
      const done = () => resolve();
      this.video.addEventListener("loadedmetadata", done, { once: true });
      setTimeout(done, 3000);
    });
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    this.video.srcObject = null;
  }

  get running(): boolean {
    return !!this.track && this.track.readyState === "live";
  }

  /**
   * Holds exposure, focus and white balance where they are, so frames don't flicker as
   * the camera keeps adjusting between shots. Returns whether the camera allowed it.
   */
  async lock(): Promise<boolean> {
    if (!this.track || this.locked) return this.locked;
    const caps = (this.track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    const want: Record<string, string> = {};
    for (const k of ["exposureMode", "focusMode", "whiteBalanceMode"]) {
      const modes = caps[k] as string[] | undefined;
      if (modes?.includes("manual")) want[k] = "manual";
    }
    if (!Object.keys(want).length) return false;
    try {
      await this.track.applyConstraints({ advanced: [want as MediaTrackConstraintSet] });
      this.locked = true;
    } catch {
      this.locked = false;
    }
    return this.locked;
  }

  async unlock(): Promise<void> {
    if (!this.track || !this.locked) return;
    try {
      await this.track.applyConstraints({ advanced: [{ exposureMode: "continuous", focusMode: "continuous", whiteBalanceMode: "continuous" } as MediaTrackConstraintSet] });
    } catch {
      /* keep going */
    }
    this.locked = false;
  }

  /**
   * The current frame cropped to the film's shape (width / height), at most `maxW` wide.
   * The crop matches what the viewfinder shows (centred, like object-fit: cover).
   */
  grab(aspect: number, maxW: number): HTMLCanvasElement {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    let sw = vw;
    let sh = Math.round(vw / aspect);
    if (sh > vh) {
      sh = vh;
      sw = Math.round(vh * aspect);
    }
    const sx = Math.round((vw - sw) / 2);
    const sy = Math.round((vh - sh) / 2);
    const w = Math.min(maxW, sw) & ~1;
    const h = Math.round(w / aspect) & ~1;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    if (this.front) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, w, h);
    return c;
  }
}

export function toJpeg(c: HTMLCanvasElement, q: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    c.toBlob(
      (b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a)), reject) : reject(new Error("Could not save the frame"))),
      "image/jpeg",
      q,
    ),
  );
}

export function shrink(src: HTMLCanvasElement, w: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = Math.round((src.height * w) / src.width);
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
