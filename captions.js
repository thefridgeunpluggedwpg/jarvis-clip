import { Input, BlobSource, ALL_FORMATS, AudioBufferSink } from './vendor/mediabunny.min.mjs';

const SAMPLE_RATE = 16000;

let worker = null;
let reqId = 0;
const pending = new Map();
let progressHandler = null;

export function setCaptionProgressHandler(fn) {
  progressHandler = fn;
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./caption-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'progress' || msg.type === 'ready') {
      progressHandler?.(msg);
    }
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') reject(new Error(msg.error || 'Caption worker failed.'));
      else resolve(msg);
    } else if (msg.type === 'error' && !msg.id) {
      console.warn('Caption worker', msg.error);
    }
  };
  worker.onerror = (err) => {
    console.warn('Caption worker error', err);
  };
  return worker;
}

function callWorker(payload, transfer = []) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...payload, id }, transfer);
  });
}

export async function loadCaptionModel() {
  return callWorker({ type: 'load' });
}

function mixToMono(buffer) {
  const n = buffer.length;
  const chs = buffer.numberOfChannels;
  const out = new Float32Array(n);
  if (chs === 1) {
    out.set(buffer.getChannelData(0));
    return out;
  }
  for (let c = 0; c < chs; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += data[i];
  }
  const inv = 1 / chs;
  for (let i = 0; i < n; i++) out[i] *= inv;
  return out;
}

function resampleLinear(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const outLen = Math.max(1, Math.round(input.length * toRate / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const f = x - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}

export async function extractClipAudio16k(file, start, end) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This clip has no audio track.');
    const sink = new AudioBufferSink(track);
    const duration = Math.max(0.05, end - start);
    const collected = [];
    let rate = 48000;
    let lastYield = performance.now();
    for await (const wrapped of sink.buffers(start, end)) {
      const buf = wrapped.buffer;
      rate = buf.sampleRate;
      collected.push(mixToMono(buf));
      if (performance.now() - lastYield > 24) {
        await new Promise((r) => setTimeout(r, 0));
        lastYield = performance.now();
      }
    }
    if (!collected.length) throw new Error('Could not decode audio for captions.');
    let total = 0;
    for (const c of collected) total += c.length;
    const joined = new Float32Array(total);
    let o = 0;
    for (const c of collected) {
      joined.set(c, o);
      o += c.length;
    }
    const wanted = Math.max(1, Math.round(duration * SAMPLE_RATE));
    const resampled = resampleLinear(joined, rate, SAMPLE_RATE);
    if (resampled.length === wanted) return resampled;
    const out = new Float32Array(wanted);
    out.set(resampled.subarray(0, Math.min(wanted, resampled.length)));
    return out;
  } finally {
    try { input.dispose(); } catch {}
  }
}

export function cuesFromTranscript(result) {
  const chunks = Array.isArray(result && result.chunks) ? result.chunks : [];
  const words = [];
  for (const ch of chunks) {
    const ts = ch.timestamp || [0, 0];
    const start = Number(ts[0]);
    const end = Number(ts[1]);
    const raw = String(ch.text || '').trim();
    if (!raw || !Number.isFinite(start)) continue;
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length <= 1) {
      words.push({ text: raw, start, end: Number.isFinite(end) && end > start ? end : start + 0.35 });
    } else {
      const dur = (Number.isFinite(end) && end > start ? end - start : parts.length * 0.25);
      const step = dur / parts.length;
      parts.forEach((p, i) => {
        words.push({ text: p, start: start + i * step, end: start + (i + 1) * step });
      });
    }
  }
  if (!words.length) {
    const text = String(result && result.text || '').trim();
    if (!text) return [];
    const parts = text.split(/\s+/).filter(Boolean);
    const cues = [];
    for (let i = 0; i < parts.length; i += 3) {
      const group = parts.slice(i, i + 3);
      const start = (i / Math.max(1, parts.length)) * 4;
      cues.push({
        start,
        end: start + Math.max(0.6, group.length * 0.35),
        text: group.join(' '),
        words: group.map((w, k) => ({ text: w, start: start + k * 0.3, end: start + (k + 1) * 0.3 })),
      });
    }
    return cues;
  }

  const cues = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    cues.push({
      start: buf[0].start,
      end: buf[buf.length - 1].end,
      text: buf.map((w) => w.text).join(' '),
      words: buf.slice(),
    });
    buf = [];
  };
  for (const w of words) {
    if (!buf.length) {
      buf.push(w);
      continue;
    }
    const gap = w.start - buf[buf.length - 1].end;
    const span = w.end - buf[0].start;
    if (buf.length >= 3 || gap > 0.38 || span > 1.35) flush();
    buf.push(w);
  }
  flush();
  return cues;
}

export async function transcribeClip(file, clip, { onProgress } = {}) {
  if (onProgress) setCaptionProgressHandler(onProgress);
  const audio = await extractClipAudio16k(file, clip.start, clip.end);
  const result = await callWorker({ type: 'transcribe', audio, sampleRate: SAMPLE_RATE }, [audio.buffer]);
  return cuesFromTranscript(result);
}

export function cueAt(cues, time) {
  if (!cues || !cues.length) return null;
  for (const cue of cues) {
    if (time >= cue.start - 0.04 && time < cue.end + 0.05) return cue;
  }
  return null;
}

export function drawCaptions(ctx, time, cues, width, height, { hasTitle = false } = {}) {
  const cue = cueAt(cues, time);
  if (!cue) return;
  const words = (cue.words && cue.words.length ? cue.words : [{ text: cue.text, start: cue.start, end: cue.end }]);
  const size = Math.max(42, Math.round(height * 0.052));
  ctx.font = `700 ${size}px "Barlow Condensed", "Source Sans Pro", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(8, Math.round(size * 0.16));
  const y = Math.round(height * (hasTitle ? 0.68 : 0.72));
  const maxW = width - 48;
  const gap = Math.round(size * 0.28);
  const widths = words.map((w) => ctx.measureText(w.text).width);
  let total = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, words.length - 1);
  let scale = 1;
  if (total > maxW) scale = maxW / total;
  const drawSize = Math.max(28, Math.round(size * scale));
  ctx.font = `700 ${drawSize}px "Barlow Condensed", "Source Sans Pro", sans-serif`;
  ctx.lineWidth = Math.max(7, Math.round(drawSize * 0.16));
  const ws = words.map((w) => ctx.measureText(w.text).width);
  total = ws.reduce((a, b) => a + b, 0) + gap * Math.max(0, words.length - 1);
  let x = (width - total) / 2;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const active = time >= w.start && time < (w.end + 0.02);
    const cx = x + ws[i] / 2;
    ctx.strokeStyle = '#000';
    ctx.strokeText(w.text, cx, y);
    ctx.fillStyle = active ? '#E2B03A' : '#FFFFFF';
    ctx.fillText(w.text, cx, y);
    x += ws[i] + gap;
  }
}

export function localFrameTime(sampleTimestamp, clipStart) {
  const t = Number(sampleTimestamp) || 0;
  if (t >= clipStart - 0.08) return Math.max(0, t - clipStart);
  return Math.max(0, t);
}
