// Encodes the timeline to an MP4 file inside the browser.
import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer.mjs";
import { W, H, FPS, camera } from "./timeline.js";
import { drawFrame } from "./draw.js";
import { RATE } from "./music.js";

const VIDEO = [["avc1.640028", "avc"], ["avc1.4d0028", "avc"], ["avc1.42e028", "avc"], ["hvc1.1.6.L123.B0", "hevc"], ["vp09.00.40.08", "vp9"], ["av01.0.08M.08", "av1"]];
const AUDIO = [["mp4a.40.2", "aac"], ["opus", "opus"]];

async function pick(Encoder, list, base) {
  for (const [codec, name] of list) {
    const config = { ...base, codec };
    try {
      if ((await Encoder.isConfigSupported(config)).supported) return { config, name };
    } catch { /* this browser does not know the codec */ }
  }
  return null;
}

/** Describe AAC sound ourselves: Safari 26 hands over a whole ES descriptor in place of the two-byte
    AudioSpecificConfig (WebKit bug 302253), and then players cannot read the sound and stay silent. */
export function audioMeta(codec, meta) {
  if (codec !== "aac" || !meta?.decoderConfig) return meta;
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000], channels = 2, lowComplexity = 2;
  const bits = (lowComplexity << 11) | (rates.indexOf(RATE) << 7) | (channels << 3);
  return { ...meta, decoderConfig: { codec: "mp4a.40.2", sampleRate: RATE, numberOfChannels: channels, description: new Uint8Array([bits >> 8, bits & 255]) } };
}

export const canExport = () => typeof VideoEncoder !== "undefined";

export async function exportVideo(tl, scene, sound, { onProgress, signal }) {
  const video = await pick(VideoEncoder, VIDEO, { width: W, height: H, bitrate: 10_000_000, framerate: FPS });
  if (!video) throw new Error("This browser cannot make videos. Try a recent Chrome, Edge or Safari on a computer.");
  const audio = sound && typeof AudioEncoder !== "undefined"
    ? await pick(AudioEncoder, AUDIO, { sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 }) : null;

  let failed = null;
  const fail = (e) => (failed ||= e);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, fastStart: "in-memory", video: { codec: video.name, width: W, height: H, frameRate: FPS },
    ...(audio && { audio: { codec: audio.name, sampleRate: RATE, numberOfChannels: 2 } }) });
  const check = () => {
    if (failed) throw failed;
    signal?.throwIfAborted();
  };

  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: fail });
  let aenc;
  try {
    if (audio) {
      aenc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, audioMeta(audio.name, meta)), error: fail });
      aenc.configure(audio.config);
      const step = RATE / 10;
      for (let i = 0; i < sound[0].length; i += step) {
        const n = Math.min(step, sound[0].length - i), data = new Float32Array(2 * n);
        sound.forEach((c, ch) => data.set(c.subarray(i, i + n), ch * n));
        const chunk = new AudioData({ format: "f32-planar", sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / RATE) * 1e6), data });
        aenc.encode(chunk);
        chunk.close();
      }
      await aenc.flush();
      check();
    }
    enc.configure(video.config);
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [W, H];
    const ctx = canvas.getContext("2d", { alpha: false }), total = Math.round(tl.duration * FPS);
    let rest = performance.now();
    for (let i = 0; i < total; i++) {
      const t = i / FPS;
      await scene.globe.ready(camera(tl, t), W);
      drawFrame(ctx, tl, t, scene);
      const frame = new VideoFrame(canvas, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / FPS) });
      enc.encode(frame, { keyFrame: i % 60 === 0 });
      frame.close();
      while (enc.encodeQueueSize > 6 && !failed) await new Promise((ok) => setTimeout(ok, 4));
      if (performance.now() - rest > 60) {     // keep the page responsive
        onProgress?.((i + 1) / total);
        await new Promise((ok) => setTimeout(ok));
        rest = performance.now();
      }
      check();
    }
    await enc.flush();
    check();
  } finally {
    if (enc.state !== "closed") enc.close();
    if (aenc && aenc.state !== "closed") aenc.close();
  }
  muxer.finalize();
  onProgress?.(1);
  return { blob: new Blob([target.buffer], { type: "video/mp4" }), video: video.name, audio: audio?.name || null };
}
