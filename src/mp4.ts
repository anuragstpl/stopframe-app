// MP4 export with the phone's own H.264 encoder (WebCodecs) and an MP4 muxer.
import { ArrayBufferTarget, Muxer } from "mp4-muxer";

export interface Mp4Job {
  /** Picture URLs in order, and how many film frames each is held for. */
  urls: string[];
  holds: number[];
  fps: number;
  width: number;
  height: number;
  /** Soundtrack bytes (any format the WebView can decode), or null. */
  audio: ArrayBuffer | null;
  onProgress(done: number, total: number): void;
}

export function mp4Supported(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
}

async function pickCodec(width: number, height: number, fps: number): Promise<VideoEncoderConfig | null> {
  for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42e028", "avc1.640033", "avc1.42001f"]) {
    const cfg: VideoEncoderConfig = { codec, width, height, bitrate: Math.round(width * height * 3.2), framerate: fps, avc: { format: "avc" } };
    try {
      const r = await VideoEncoder.isConfigSupported(cfg);
      if (r.supported) return cfg;
    } catch {
      /* next */
    }
  }
  return null;
}

interface AudioPlan {
  buffer: AudioBuffer;
  codec: "aac" | "opus";
  config: AudioEncoderConfig;
}

async function planAudio(bytes: ArrayBuffer, seconds: number): Promise<AudioPlan | null> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") return null;
  const rate = 48000;
  let buffer: AudioBuffer;
  try {
    const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * rate)), rate);
    buffer = await ctx.decodeAudioData(bytes.slice(0));
  } catch {
    return null;
  }
  const channels = Math.min(2, buffer.numberOfChannels);
  for (const [codec, c] of [
    ["aac", "mp4a.40.2"],
    ["opus", "opus"],
  ] as const) {
    const config: AudioEncoderConfig = { codec: c, sampleRate: rate, numberOfChannels: channels, bitrate: 128000 };
    try {
      if ((await AudioEncoder.isConfigSupported(config)).supported) return { buffer, codec, config };
    } catch {
      /* next */
    }
  }
  return null;
}

export async function encodeMp4(job: Mp4Job): Promise<{ bytes: Uint8Array; audio: boolean }> {
  const total = job.holds.reduce((a, b) => a + b, 0);
  const seconds = total / job.fps;
  let w = job.width & ~1;
  let h = job.height & ~1;
  let cfg = await pickCodec(w, h, job.fps);
  if (!cfg) {
    // Some encoders top out below 1080 wide: try half size.
    w = Math.round(w / 2) & ~1;
    h = Math.round(h / 2) & ~1;
    cfg = await pickCodec(w, h, job.fps);
  }
  if (!cfg) throw new Error("This phone's video encoder can't make this MP4. Try GIF instead.");
  const audio = job.audio ? await planAudio(job.audio, seconds) : null;

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: "avc", width: w, height: h, frameRate: job.fps },
    audio: audio ? { codec: audio.codec, sampleRate: audio.config.sampleRate, numberOfChannels: audio.config.numberOfChannels } : undefined,
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  let failed: unknown = null;
  const venc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => (failed = e) });
  venc.configure(cfg);

  const step = 1e6 / job.fps;
  let n = 0;
  for (let i = 0; i < job.urls.length; i++) {
    const blob = await (await fetch(job.urls[i])).blob();
    const bmp = await createImageBitmap(blob, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
    for (let k = 0; k < Math.max(1, job.holds[i]); k++) {
      const frame = new VideoFrame(bmp, { timestamp: Math.round(n * step), duration: Math.round(step) });
      venc.encode(frame, { keyFrame: n % (job.fps * 2) === 0 });
      frame.close();
      n++;
      // Don't let the encoder queue grow without limit on long films.
      while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 5));
    }
    bmp.close();
    if (failed) throw failed;
    job.onProgress(i + 1, job.urls.length);
  }
  await venc.flush();
  venc.close();
  if (failed) throw failed;

  if (audio) {
    const aenc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => (failed = e) });
    aenc.configure(audio.config);
    const rate = audio.config.sampleRate;
    const ch = audio.config.numberOfChannels;
    const length = Math.min(audio.buffer.length, Math.ceil(seconds * rate));
    const fade = Math.min(length, Math.round(rate * 0.4));
    const block = 4096;
    for (let start = 0; start < length; start += block) {
      const frames = Math.min(block, length - start);
      const data = new Float32Array(frames * ch);
      for (let c = 0; c < ch; c++) {
        const src = audio.buffer.getChannelData(Math.min(c, audio.buffer.numberOfChannels - 1));
        for (let i = 0; i < frames; i++) {
          const at = start + i;
          const gain = at > length - fade ? (length - at) / fade : 1;
          data[c * frames + i] = src[at] * gain;
        }
      }
      const ad = new AudioData({ format: "f32-planar", sampleRate: rate, numberOfFrames: frames, numberOfChannels: ch, timestamp: Math.round((start / rate) * 1e6), data });
      aenc.encode(ad);
      ad.close();
    }
    await aenc.flush();
    aenc.close();
    if (failed) throw failed;
  }
  muxer.finalize();
  return { bytes: new Uint8Array(muxer.target.buffer), audio: !!audio };
}
