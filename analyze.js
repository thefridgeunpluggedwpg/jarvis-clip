import { Input, BlobSource, ALL_FORMATS, AudioBufferSink } from './vendor/mediabunny.min.mjs';

const HOP = 0.05;
const CHUNK = 2;
const MIN_CLIP = 15;
const MAX_CLIP = 45;
const PRE = 5;
const POST = 12;
const MAX_CLIPS = 24;

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export async function openInput(file) {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  return input;
}

function yieldUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function rmsOfChannel(data, start, end) {
  let sum = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = data[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[i];
}

export function clipsFromEnergy(energy, duration, hop = HOP) {
  const values = Array.from(energy).filter((v) => v > 0);
  if (!values.length) return [];
  const sorted = values.slice().sort((a, b) => a - b);
  const med = percentile(sorted, 0.5);
  const p80 = percentile(sorted, 0.8);
  const threshold = Math.max(med * 2.4, p80 * 0.85, 0.02);

  const peaks = [];
  for (let i = 1; i < energy.length - 1; i++) {
    const v = energy[i];
    if (v >= threshold && v >= energy[i - 1] && v >= energy[i + 1]) {
      peaks.push({ i, t: i * hop, v });
    }
  }
  peaks.sort((a, b) => b.v - a.v);

  const used = [];
  const clips = [];
  for (const peak of peaks) {
    if (clips.length >= MAX_CLIPS) break;
    let start = Math.max(0, peak.t - PRE);
    let end = Math.min(duration, peak.t + POST);
    if (end - start < MIN_CLIP) {
      const mid = (start + end) / 2;
      start = Math.max(0, mid - MIN_CLIP / 2);
      end = Math.min(duration, start + MIN_CLIP);
      start = Math.max(0, end - MIN_CLIP);
    }
    if (end - start > MAX_CLIP) {
      start = Math.max(0, peak.t - PRE);
      end = Math.min(duration, start + MAX_CLIP);
    }
    const tooClose = used.some((c) => Math.abs(peak.t - c.peak) < 6);
    if (tooClose) continue;
    used.push({ start, end, peak: peak.t });
    clips.push({
      start,
      end,
      reason: 'Loud moment',
      peak: peak.t,
    });
  }
  clips.sort((a, b) => a.start - b.start);
  return clips;
}

export async function findLoudMoments(input, { onProgress } = {}) {
  const audio = await input.getPrimaryAudioTrack();
  const duration = await input.computeDuration();
  if (!audio) {
    return {
      duration,
      clips: [],
      error: 'no-audio',
      message: 'No audio track was found. Mark clips by hand from the playhead.',
    };
  }

  let canDecode = true;
  try {
    canDecode = await audio.canDecode();
  } catch {
    canDecode = true;
  }
  if (canDecode === false) {
    return {
      duration,
      clips: [],
      error: 'undecodable',
      message: 'This video’s audio could not be decoded. Mark clips by hand from the playhead.',
    };
  }

  const sink = new AudioBufferSink(audio);
  const binCount = Math.max(1, Math.ceil(duration / HOP));
  const energy = new Float32Array(binCount);
  let lastYield = performance.now();

  try {
    for (let t = 0; t < duration; t += CHUNK) {
      const end = Math.min(duration, t + CHUNK);
      for await (const wrapped of sink.buffers(t, end)) {
        const buf = wrapped.buffer;
        const ts = wrapped.timestamp;
        const channel = buf.getChannelData(0);
        const sr = buf.sampleRate;
        const win = Math.max(1, Math.round(HOP * sr));
        for (let s = 0; s < channel.length; s += win) {
          const rms = rmsOfChannel(channel, s, Math.min(channel.length, s + win));
          const idx = Math.min(binCount - 1, Math.max(0, Math.floor((ts + s / sr) / HOP)));
          energy[idx] = Math.max(energy[idx], rms);
        }
      }
      const ratio = Math.min(1, end / duration);
      onProgress?.(ratio);
      if (performance.now() - lastYield > 24) {
        await yieldUi();
        lastYield = performance.now();
      }
    }
  } catch (err) {
    return {
      duration,
      clips: [],
      error: 'decode-failed',
      message: 'This video’s audio could not be decoded. Mark clips by hand from the playhead.',
      detail: String(err && err.message ? err.message : err),
    };
  }

  const clips = clipsFromEnergy(energy, duration);
  return {
    duration,
    clips,
    error: null,
    message: clips.length
      ? `Found ${clips.length} loud moment${clips.length === 1 ? '' : 's'}.`
      : 'No loud moments stood out. Add clips by hand from the playhead.',
  };
}
