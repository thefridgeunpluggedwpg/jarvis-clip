import {
  Input,
  Output,
  Mp4OutputFormat,
  BufferTarget,
  BlobSource,
  ALL_FORMATS,
  Conversion,
  QUALITY_HIGH,
  canEncodeVideo,
  canEncodeAudio,
  CanvasSink,
} from './vendor/mediabunny.min.mjs';
import { registerAacEncoder } from './vendor/mediabunny-aac-encoder.min.mjs';
import { drawCaptions, localFrameTime } from './captions.js';

let aacReady = null;
async function ensureSoftwareAac() {
  if (!aacReady) {
    aacReady = Promise.resolve().then(() => { registerAacEncoder(); });
  }
  await aacReady;
}


export function cropRect(srcW, srcH, pan = 0.5) {
  const targetAspect = 9 / 16;
  const srcAspect = srcW / Math.max(1, srcH);
  const p = Math.min(1, Math.max(0, pan));
  if (srcAspect > targetAspect) {
    const width = Math.max(2, Math.round(srcH * targetAspect));
    const evenW = width - (width % 2);
    const maxLeft = Math.max(0, srcW - evenW);
    const left = Math.round(p * maxLeft);
    return { left, top: 0, width: evenW, height: srcH - (srcH % 2) };
  }
  const height = Math.max(2, Math.round(srcW / targetAspect));
  const evenH = height - (height % 2);
  const maxTop = Math.max(0, srcH - evenH);
  const top = Math.round(0.5 * maxTop);
  return { left: 0, top, width: srcW - (srcW % 2), height: evenH };
}

export async function pickOutputSize(crop) {
  const can1080 = await canEncodeVideo('avc', { width: 1080, height: 1920 }).catch(() => false);
  if (can1080 && crop.width >= 720) return { width: 1080, height: 1920 };
  const can720 = await canEncodeVideo('avc', { width: 720, height: 1280 }).catch(() => false);
  if (can720) return { width: 720, height: 1280 };
  if (await canEncodeVideo('avc').catch(() => false)) {
    return { width: 720, height: 1280 };
  }
  return null;
}

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const c = new OffscreenCanvas(width, height);
      if (c.getContext('2d')) return c;
    } catch {}
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function drawTitle(ctx, title, width, height) {
  if (!title || !title.trim()) return;
  const text = title.trim();
  const size = Math.max(36, Math.round(height * 0.045));
  ctx.font = `700 ${size}px "Barlow Condensed", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(4, size / 8);
  ctx.strokeStyle = 'rgba(22,19,15,0.85)';
  ctx.fillStyle = '#F4EBDA';
  const y = height - Math.round(height * 0.08);
  ctx.strokeText(text, width / 2, y, width - 48);
  ctx.fillText(text, width / 2, y, width - 48);
}

function overlayCanvas(sample, clip, width, height, burnCaptions) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  sample.draw(ctx, 0, 0, width, height);
  const hasTitle = !!(clip.title && clip.title.trim());
  if (hasTitle) drawTitle(ctx, clip.title, width, height);
  if (burnCaptions && clip.cues && clip.cues.length) {
    const t = localFrameTime(sample.timestamp, clip.start);
    drawCaptions(ctx, t, clip.cues, width, height, { hasTitle });
  }
  return canvas;
}

export async function exportClip(file, clip, { pan = 0.5, onProgress, burnCaptions = false } = {}) {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error('This file has no video track.');
    const srcW = videoTrack.displayWidth;
    const srcH = videoTrack.displayHeight;
    const crop = cropRect(srcW, srcH, pan);
    const size = await pickOutputSize(crop);
    if (!size) {
      input.dispose();
      return exportWithRecorder(file, clip, { pan, crop, width: 720, height: 1280, onProgress, burnCaptions });
    }

    await ensureSoftwareAac();
    const canAac = await canEncodeAudio('aac').catch(() => false);
    const target = new BufferTarget();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });

    const hasOverlay = !!(clip.title && clip.title.trim()) || !!(burnCaptions && clip.cues && clip.cues.length);
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start: clip.start, end: clip.end },
      video: {
        width: size.width,
        height: size.height,
        crop,
        fit: 'fill',
        codec: 'avc',
        bitrate: QUALITY_HIGH,
        forceTranscode: true,
        process: hasOverlay
          ? (sample) => overlayCanvas(sample, clip, size.width, size.height, burnCaptions)
          : undefined,
        processedWidth: hasOverlay ? size.width : undefined,
        processedHeight: hasOverlay ? size.height : undefined,
      },
      audio: canAac
        ? { codec: 'aac', bitrate: QUALITY_HIGH }
        : undefined,
      showWarnings: false,
    });

    if (!conversion.isValid) {
      const reasons = (conversion.discardedTracks || [])
        .map((t) => t.reason)
        .join(', ');
      await conversion.cancel().catch(() => {});
      input.dispose();
      return exportWithRecorder(file, clip, {
        pan,
        crop,
        width: size.width,
        height: size.height,
        onProgress,
        burnCaptions,
      });
    }

    conversion.onProgress = (p) => onProgress?.(p);
    await conversion.execute();
    const buffer = target.buffer;
    if (!buffer) throw new Error('Export finished without a file.');
    const name = clip.filename || 'clip.mp4';
    return new File([buffer], name, { type: 'video/mp4' });
  } finally {
    try { input.dispose(); } catch {}
  }
}

export async function exportAllKept(file, clips, { pan = 0.5, onProgress, burnCaptions = false } = {}) {
  const out = [];
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const exported = await exportClip(file, clip, {
      pan,
      burnCaptions,
      onProgress: (p) => onProgress?.({ index: i, total: clips.length, progress: p }),
    });
    out.push(exported);
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}

function pickRecorderMime() {
  const types = [
    'video/mp4;codecs=avc1.42001E,mp4a.40.2',
    'video/mp4;codecs=avc1.4d002a,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  if (typeof MediaRecorder === 'undefined') return null;
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

async function exportWithRecorder(file, clip, { pan, crop, width, height, onProgress, burnCaptions = false }) {
  const mime = pickRecorderMime();
  if (mime === null) {
    throw new Error('This browser cannot export video (no WebCodecs or MediaRecorder).');
  }
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.playsInline = true;
  video.muted = true;
  video.preload = 'auto';
  video.src = url;
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = () => reject(new Error('Could not load the video for export.'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const canvasStream = canvas.captureStream(30);

  let audioCtx = null;
  let audioDest = null;
  try {
    audioCtx = new AudioContext();
    const src = audioCtx.createMediaElementSource(video);
    audioDest = audioCtx.createMediaStreamDestination();
    src.connect(audioDest);
  } catch {
    audioDest = null;
  }

  const tracks = [...canvasStream.getVideoTracks()];
  if (audioDest) tracks.push(...audioDest.stream.getAudioTracks());
  const stream = new MediaStream(tracks);
  const chunks = [];
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };

  video.currentTime = clip.start;
  await new Promise((resolve) => {
    const done = () => resolve();
    video.addEventListener('seeked', done, { once: true });
  });
  video.muted = false;
  if (audioCtx && audioCtx.state === 'suspended') await audioCtx.resume();

  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.start(200);
  await video.play();

  await new Promise((resolve) => {
    const tick = () => {
      const t = video.currentTime;
      const span = Math.max(0.01, clip.end - clip.start);
      onProgress?.(Math.min(1, (t - clip.start) / span));
      drawCroppedFrame(ctx, video, crop, width, height, clip, burnCaptions);
      if (t >= clip.end - 0.04 || video.ended) {
        video.pause();
        resolve();
        return;
      }
      if (typeof video.requestVideoFrameCallback === 'function') {
        video.requestVideoFrameCallback(tick);
      } else {
        requestAnimationFrame(tick);
      }
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(tick);
    } else {
      requestAnimationFrame(tick);
    }
  });

  recorder.stop();
  await stopped;
  canvasStream.getTracks().forEach((t) => t.stop());
  stream.getTracks().forEach((t) => t.stop());
  if (audioCtx) await audioCtx.close().catch(() => {});
  URL.revokeObjectURL(url);

  const type = recorder.mimeType || mime || 'video/mp4';
  const ext = type.includes('webm') ? 'webm' : 'mp4';
  const base = (clip.filename || 'clip.mp4').replace(/\.(mp4|webm)$/i, '');
  return new File(chunks, `${base}.${ext}`, { type: type.includes('webm') ? 'video/webm' : 'video/mp4' });
}

function drawCroppedFrame(ctx, video, crop, width, height, clip, burnCaptions) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  const vw = video.videoWidth || 1;
  const vh = video.videoHeight || 1;
  const c = crop || cropRect(vw, vh, 0.5);
  ctx.drawImage(video, c.left, c.top, c.width, c.height, 0, 0, width, height);
  const title = clip && clip.title;
  const hasTitle = !!(title && title.trim());
  if (hasTitle) drawTitle(ctx, title, width, height);
  if (burnCaptions && clip && clip.cues && clip.cues.length) {
    const t = Math.max(0, (video.currentTime || 0) - (clip.start || 0));
    drawCaptions(ctx, t, clip.cues, width, height, { hasTitle });
  }
}

export async function grabPoster(file, time, pan = 0.5) {
  try {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) {
      input.dispose();
      return null;
    }
    const crop = cropRect(track.displayWidth, track.displayHeight, pan);
    const sink = new CanvasSink(track, {
      width: 180,
      height: 320,
      crop,
      fit: 'fill',
    });
    const wrapped = await sink.getCanvas(time);
    input.dispose();
    if (!wrapped) return null;
    const canvas = wrapped.canvas;
    if (canvas.convertToBlob) return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.8));
  } catch {
    return null;
  }
}

export function clipFilename(index, start) {
  const total = Math.max(0, Math.floor(start));
  const m = Math.floor(total / 60);
  const s = total % 60;
  const n = String(index + 1).padStart(2, '0');
  return `clip-${n}-${m}m${String(s).padStart(2, '0')}s.mp4`;
}
