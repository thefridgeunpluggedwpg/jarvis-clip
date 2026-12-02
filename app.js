import { findLoudMoments, openInput, formatTime } from './analyze.js';
import { exportAllKept, grabPoster, clipFilename, cropRect } from './export.js';
import { transcribeClip } from './captions.js';

const $ = (id) => document.getElementById(id);

const state = {
  file: null,
  objectUrl: null,
  duration: 0,
  width: 0,
  height: 0,
  pan: 0.5,
  clips: [],
  exports: [],
  analyzing: false,
  exporting: false,
  captioning: false,
  burnCaptions: true,
  captionDevice: null,
  captionMs: null,
  input: null,
};

let installEvent = null;

function show(el, on) {
  el.hidden = !on;
}

function setStatus(id, text) {
  $(id).textContent = text || '';
}

function revokeUrl() {
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
}

async function closeInput() {
  if (state.input) {
    try { state.input.dispose(); } catch {}
    state.input = null;
  }
}

function applyCropPan() {
  const video = $('player');
  const wrap = $('playerWrap');
  if (!video.videoWidth || !video.videoHeight) return;
  const wrapH = wrap.clientHeight || 1;
  const wrapW = wrap.clientWidth || 1;
  const vh = wrapH;
  const vw = (video.videoWidth / video.videoHeight) * vh;
  video.style.height = `${vh}px`;
  video.style.width = `${vw}px`;
  const maxShift = Math.max(0, (vw - wrapW) / 2);
  const shift = (0.5 - state.pan) * 2 * maxShift;
  video.style.left = '50%';
  video.style.transform = `translateX(calc(-50% + ${shift}px))`;
}

function syncPlayhead() {
  $('playhead').textContent = formatTime($('player').currentTime || 0);
}

async function loadFile(file) {
  if (!file) return;
  await closeInput();
  revokeUrl();
  state.file = file;
  state.clips = [];
  state.exports = [];
  state.pan = 0.5;
  state.duration = 0;
  show($('exportList'), false);
  show($('shareAllBtn'), false);
  show($('iosTip'), false);
  setStatus('batchStatus', '');
  setStatus('findNote', '');
  $('clipList').innerHTML = '';
  show($('disclaimer'), true);
  $('exportAllBtn').disabled = true;
  if ($('captionAllBtn')) $('captionAllBtn').disabled = true;

  try {
    state.input = await openInput(file);
    state.duration = await state.input.computeDuration();
    const track = await state.input.getPrimaryVideoTrack();
    if (track) {
      state.width = track.displayWidth;
      state.height = track.displayHeight;
    }
  } catch (err) {
    state.input = null;
    console.warn('mediabunny open failed, using element metadata', err);
  }

  state.objectUrl = URL.createObjectURL(file);
  const player = $('player');
  player.src = state.objectUrl;
  await new Promise((resolve) => {
    const done = () => resolve();
    player.addEventListener('loadedmetadata', done, { once: true });
    player.addEventListener('error', done, { once: true });
  });
  if (!state.duration) state.duration = player.duration || 0;
  if (!state.width) state.width = player.videoWidth || 0;
  if (!state.height) state.height = player.videoHeight || 0;

  const dims = state.width && state.height ? `${state.width}×${state.height}` : 'video';
  $('fileMeta').textContent = `${file.name} · ${formatTime(state.duration)} · ${dims}`;
  show($('home'), false);
  show($('editor'), true);
  applyCropPan();
  syncPlayhead();
}

function clipModel(partial, index) {
  const start = Math.max(0, Number(partial.start) || 0);
  let end = Math.min(state.duration || start + 15, Number(partial.end) || start + 20);
  if (end <= start) end = Math.min(state.duration, start + 15);
  return {
    id: partial.id || `c-${Date.now()}-${index || 0}-${Math.random().toString(16).slice(2)}`,
    start,
    end,
    reason: partial.reason || 'Added by hand',
    kept: partial.kept !== false,
    title: partial.title || '',
    thumb: partial.thumb || '',
    peak: partial.peak,
    cues: partial.cues || [],
  };
}

function keptClips() {
  return state.clips.filter((c) => c.kept);
}

function captionBlock(clip) {
  if (!clip.cues || !clip.cues.length) {
    return clip.captionError
      ? `<p class="caption-meta">${escapeHtml(clip.captionError)}</p>`
      : '';
  }
  const lines = clip.cues.map((cue, i) => `
    <li>
      <label class="sr-only" for="cap-${clip.id}-${i}">Caption ${i + 1}</label>
      <input class="caption-line" id="cap-${clip.id}-${i}" data-act="caption" data-cue="${i}" type="text" value="${escapeAttr(cue.text)}">
    </li>`).join('');
  return `<p class="caption-meta">Auto-captions — tap a line to fix it</p><ul class="caption-list">${lines}</ul>`;
}

function updateActionButtons() {
  const ready = keptClips().length > 0 && !!state.file && !state.exporting && !state.captioning;
  if ($('exportAllBtn')) $('exportAllBtn').disabled = !ready;
  if ($('captionAllBtn')) $('captionAllBtn').disabled = !ready;
}

function renderClips() {
  const list = $('clipList');
  // Keep the user's place in the list: rebuilding the cards must never
  // jump the view back to the top (or collapse it) after a tap.
  const scrollTop = list.scrollTop;
  // Once clips exist the disclaimer has done its job — hide it so the
  // list owns that space. It returns if the list ever empties.
  show($('disclaimer'), state.clips.length === 0);
  list.innerHTML = '';
  state.clips.forEach((clip, index) => {
    const li = document.createElement('li');
    li.className = 'clip' + (clip.kept ? '' : ' skipped');
    li.dataset.id = clip.id;
    li.innerHTML = `
      <div class="clip-delete-reveal">
        <button type="button" data-act="delete">Delete</button>
      </div>
      <div class="clip-body">
        <img class="thumb" alt="" ${clip.thumb ? `src="${clip.thumb}"` : ''}>
        <div class="clip-info">
          <div class="range">${formatTime(clip.start)} – ${formatTime(clip.end)}</div>
          <p class="reason">${escapeHtml(clip.reason)}</p>
          <div class="keep-row">
            <button type="button" class="keep-btn" data-act="keep" aria-pressed="${clip.kept}">Keep</button>
            <button type="button" class="keep-btn" data-act="skip" aria-pressed="${!clip.kept}">Skip</button>
          </div>
          <div class="nudge-row">
            <button type="button" data-act="start-minus">Start −1s</button>
            <button type="button" data-act="start-plus">Start +1s</button>
            <button type="button" data-act="end-minus">End −1s</button>
            <button type="button" data-act="end-plus">End +1s</button>
          </div>
          <input class="title-input" data-act="title" type="text" maxlength="48" placeholder="Optional title" value="${escapeAttr(clip.title)}">
          ${captionBlock(clip)}
        </div>
      </div>
    `;
    list.appendChild(li);
    bindSwipe(li);
  });
  list.scrollTop = scrollTop;
  updateActionButtons();
  if (!state.captioning && !state.exporting) {
    setStatus('batchStatus', state.clips.length
      ? `${keptClips().length} kept of ${state.clips.length}`
      : '');
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

function bindSwipe(card) {
  const body = card.querySelector('.clip-body');
  const REVEAL = 96;
  let x0 = 0;
  let y0 = 0;
  let dx = 0;
  let mode = 'undecided';
  let open = false;

  const close = () => {
    open = false;
    body.style.transform = 'translateX(0)';
  };
  card._closeSwipe = close;

  const onStart = (e) => {
    const t = e.touches ? e.touches[0] : e;
    x0 = t.clientX;
    y0 = t.clientY;
    dx = 0;
    mode = 'undecided';
  };
  const onMove = (e) => {
    const t = e.touches ? e.touches[0] : e;
    const adx = t.clientX - x0;
    const ady = t.clientY - y0;
    if (mode === 'undecided') {
      if (Math.abs(adx) < 8 && Math.abs(ady) < 8) return;
      mode = Math.abs(adx) > Math.abs(ady) ? 'swipe' : 'scroll';
    }
    if (mode !== 'swipe') return;
    if (e.cancelable) e.preventDefault();
    dx = adx;
    const base = open ? -REVEAL : 0;
    const x = Math.min(0, Math.max(-REVEAL, base + dx));
    body.style.transform = `translateX(${x}px)`;
  };
  const onEnd = () => {
    if (mode !== 'swipe') return;
    const base = open ? -REVEAL : 0;
    const x = Math.min(0, Math.max(-REVEAL, base + dx));
    open = x < -REVEAL * 0.45;
    body.style.transform = `translateX(${open ? -REVEAL : 0}px)`;
  };

  body.addEventListener('touchstart', onStart, { passive: true });
  body.addEventListener('touchmove', onMove, { passive: false });
  body.addEventListener('touchend', onEnd);
  body.addEventListener('touchcancel', onEnd);
}

async function fillThumbs() {
  if (!state.file) return;
  for (const clip of state.clips) {
    if (clip.thumb) continue;
    const mid = (clip.start + clip.end) / 2;
    const blob = await grabPoster(state.file, mid, state.pan);
    if (blob) {
      clip.thumb = URL.createObjectURL(blob);
      const img = document.querySelector(`[data-id="${clip.id}"] .thumb`);
      if (img) img.src = clip.thumb;
    }
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function onFindMoments() {
  if (!state.file || state.analyzing) return;
  state.analyzing = true;
  show($('findProgress'), true);
  $('findBar').style.width = '0%';
  setStatus('findStatus', 'Looking for loud moments…');
  setStatus('findNote', '');
  $('findBtn').disabled = true;
  try {
    let input = state.input;
    if (!input) {
      input = await openInput(state.file);
      state.input = input;
    }
    const result = await findLoudMoments(input, {
      onProgress: (p) => {
        $('findBar').style.width = `${Math.round(p * 100)}%`;
        setStatus('findStatus', `Scanning audio… ${Math.round(p * 100)}%`);
      },
    });
    if (result.duration) state.duration = result.duration;
    const found = (result.clips || []).map((c, i) => clipModel({ ...c, kept: true }, i));
    // Keep any hand-added clips that don't overlap a new one heavily
    const handmade = state.clips.filter((c) => c.reason === 'Added by hand');
    state.clips = found.concat(handmade);
    renderClips();
    setStatus('findNote', result.message);
    await fillThumbs();
  } catch (err) {
    setStatus('findNote', 'This video’s audio could not be decoded. Mark clips by hand from the playhead.');
    console.warn(err);
  } finally {
    state.analyzing = false;
    show($('findProgress'), false);
    $('findBtn').disabled = false;
  }
}

function addFromPlayhead() {
  if (!state.file) return;
  const start = Math.max(0, $('player').currentTime || 0);
  let end = Math.min(state.duration || start + 20, start + 20);
  if (end - start < 15 && state.duration) {
    end = Math.min(state.duration, start + 15);
  }
  if (end <= start) {
    setStatus('findNote', 'Move the playhead earlier to add a clip.');
    return;
  }
  const clip = clipModel({ start, end, reason: 'Added by hand', kept: true }, state.clips.length);
  state.clips.push(clip);
  renderClips();
  fillThumbs();
}

function adjustClip(id, field, delta) {
  const clip = state.clips.find((c) => c.id === id);
  if (!clip) return;
  if (field === 'start') {
    clip.start = Math.max(0, Math.min(clip.end - 1, clip.start + delta));
  } else {
    clip.end = Math.max(clip.start + 1, Math.min(state.duration || clip.end + delta, clip.end + delta));
  }
  clip.cues = [];
  clip.captionError = '';
  renderClips();
  fillThumbs();
}

function deleteClip(id) {
  const clip = state.clips.find((c) => c.id === id);
  if (clip && clip.thumb) URL.revokeObjectURL(clip.thumb);
  state.clips = state.clips.filter((c) => c.id !== id);
  renderClips();
}


function formatDownload(msg) {
  const loaded = Number(msg && msg.loaded) || 0;
  const total = Number(msg && msg.total) || 0;
  const hint = (msg && msg.hint) || 'about 40 MB';
  if (total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    const mb = (total / 1048576).toFixed(1);
    const got = (loaded / 1048576).toFixed(1);
    return `Downloading the caption model… ${got} / ${mb} MB (${pct}%)`;
  }
  if (msg && msg.status === 'fallback') return 'WebGPU unavailable, using the slower WASM engine…';
  if (msg && (msg.status === 'load' || msg.status === 'initiate' || msg.status === 'download')) {
    return `Downloading the caption model (${hint})…`;
  }
  if (msg && msg.status === 'ready') return 'Caption model ready.';
  return 'Preparing captions…';
}

async function onCaptionAll() {
  const clips = keptClips();
  if (!clips.length || state.captioning || !state.file) return;
  state.captioning = true;
  updateActionButtons();
  show($('exportProgress'), true);
  $('exportBar').style.width = '0%';
  const started = performance.now();
  try {
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      setStatus('batchStatus', `Captioning ${i + 1} of ${clips.length}…`);
      const cues = await transcribeClip(state.file, clip, {
        onProgress: (msg) => {
          if (msg && msg.device) state.captionDevice = msg.device;
          setStatus('batchStatus', `${formatDownload(msg)} (clip ${i + 1} of ${clips.length})`);
          if (msg && msg.total) {
            const frac = (i + Math.min(1, (msg.loaded || 0) / msg.total) * 0.4) / clips.length;
            $('exportBar').style.width = `${Math.round(frac * 100)}%`;
          }
        },
      });
      clip.cues = cues;
      clip.captionError = cues.length ? '' : 'No speech was found in this clip.';
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      $('exportBar').style.width = `${Math.round(((i + 1) / clips.length) * 100)}%`;
      state.captionMs = Number(elapsed) * 1000;
      setStatus('batchStatus', `Captioned ${i + 1} of ${clips.length} (${elapsed}s so far)`);
      renderClips();
      await new Promise((r) => setTimeout(r, 0));
    }
    const elapsed = ((performance.now() - started) / 1000).toFixed(1);
    const n = clips.filter((c) => c.cues && c.cues.length).length;
    setStatus('batchStatus', n
      ? `Auto-captions ready for ${n} clip${n === 1 ? '' : 's'} in ${elapsed}s. Fix any line before you export.`
      : 'No speech was found. You can still export without captions.');
  } catch (err) {
    setStatus('batchStatus', err && err.message ? err.message : 'Captions failed.');
    console.warn(err);
  } finally {
    const keep = $('batchStatus').textContent;
    state.captioning = false;
    show($('exportProgress'), false);
    updateActionButtons();
    renderClips();
    if (keep) setStatus('batchStatus', keep);
  }
}

async function onExportAll() {
  const clips = keptClips();
  if (!clips.length || state.exporting) return;
  state.exporting = true;
  state.exports = [];
  $('exportAllBtn').disabled = true;
  if ($('captionAllBtn')) $('captionAllBtn').disabled = true;
  show($('exportProgress'), true);
  show($('shareAllBtn'), false);
  show($('exportList'), false);
  setStatus('batchStatus', `Exporting 1 of ${clips.length}…`);
  try {
    const prepared = clips.map((c, i) => ({
      ...c,
      filename: clipFilename(i, c.start),
    }));
    const files = await exportAllKept(state.file, prepared, {
      pan: state.pan,
      burnCaptions: !!(state.burnCaptions && prepared.some((c) => c.cues && c.cues.length)),
      onProgress: ({ index, total, progress }) => {
        const overall = (index + progress) / total;
        $('exportBar').style.width = `${Math.round(overall * 100)}%`;
        setStatus('batchStatus', `Exporting ${index + 1} of ${total}… ${Math.round(progress * 100)}%`);
      },
    });
    state.exports = files;
    setStatus('batchStatus', `Exported ${files.length} clip${files.length === 1 ? '' : 's'}.`);
    show($('shareAllBtn'), true);
    renderExports(files);
    const webm = files.some((f) => f.type.includes('webm') || f.name.endsWith('.webm'));
    if (webm) {
      $('iosTip').hidden = false;
      $('iosTip').textContent = 'This browser saved WebM instead of MP4. Android Chrome can usually share MP4; try Chrome if you need MP4.';
    }
  } catch (err) {
    setStatus('batchStatus', err && err.message ? err.message : 'Export failed.');
    console.warn(err);
  } finally {
    state.exporting = false;
    show($('exportProgress'), false);
    updateActionButtons();
  }
}

function renderExports(files) {
  const list = $('exportList');
  list.innerHTML = '';
  files.forEach((file, i) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = file.name;
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn-ghost';
    save.textContent = 'Save';
    save.addEventListener('click', () => downloadFile(file));
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'btn-ghost';
    share.textContent = 'Share';
    share.addEventListener('click', () => shareFiles([file]));
    li.append(name, save, share);
    list.appendChild(li);
  });
  show(list, true);
}

function downloadFile(file) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(file);
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function shareFiles(files) {
  if (!files.length) return;
  if (navigator.canShare) {
    try {
      if (navigator.canShare({ files })) {
        await navigator.share({
          files,
          title: 'Jarvis Clip',
          text: files.length === 1 ? files[0].name : `${files.length} clips from Jarvis Clip`,
        });
        return 'shared';
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return 'aborted';
    }
  }
  files.forEach(downloadFile);
  $('iosTip').hidden = false;
  $('iosTip').textContent = files.length > 1
    ? 'This browser can’t share several files at once, so each clip was saved. Share them one at a time if you need to.'
    : 'The clip was saved to your downloads. Share it from there if Share isn’t available.';
  return 'downloaded';
}

async function onShareAll() {
  if (!state.exports.length) return;
  await shareFiles(state.exports);
}

function wirePlayerPan() {
  const wrap = $('playerWrap');
  let startX = 0;
  let startPan = 0.5;
  let dragging = false;
  const onDown = (e) => {
    const t = e.touches ? e.touches[0] : e;
    startX = t.clientX;
    startPan = state.pan;
    dragging = true;
  };
  const onMove = (e) => {
    if (!dragging) return;
    const t = e.touches ? e.touches[0] : e;
    const w = wrap.clientWidth || 1;
    const delta = (t.clientX - startX) / w;
    state.pan = Math.min(1, Math.max(0, startPan - delta));
    applyCropPan();
    if (e.cancelable) e.preventDefault();
  };
  const onUp = () => { dragging = false; };
  wrap.addEventListener('touchstart', onDown, { passive: true });
  wrap.addEventListener('touchmove', onMove, { passive: false });
  wrap.addEventListener('touchend', onUp);
  wrap.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function onListClick(e) {
  const btn = e.target.closest('button, input');
  const card = e.target.closest('.clip');
  if (!card) return;
  if (e.target.closest('.clip-body') && !btn) {
    document.querySelectorAll('.clip').forEach((c) => {
      if (c !== card && c._closeSwipe) c._closeSwipe();
    });
  }
  if (!btn) return;
  const id = card.dataset.id;
  const act = btn.dataset.act;
  const clip = state.clips.find((c) => c.id === id);
  if (!clip) return;
  if (act === 'delete') deleteClip(id);
  if (act === 'keep') { clip.kept = true; renderClips(); }
  if (act === 'skip') { clip.kept = false; renderClips(); }
  if (act === 'start-minus') adjustClip(id, 'start', -1);
  if (act === 'start-plus') adjustClip(id, 'start', 1);
  if (act === 'end-minus') adjustClip(id, 'end', -1);
  if (act === 'end-plus') adjustClip(id, 'end', 1);
}

function onListInput(e) {
  const input = e.target.closest('input[data-act="title"], input[data-act="caption"]');
  const card = e.target.closest('.clip');
  if (!input || !card) return;
  const clip = state.clips.find((c) => c.id === idSafe(card.dataset.id));
  if (!clip) return;
  if (input.dataset.act === 'title') clip.title = input.value;
  if (input.dataset.act === 'caption') {
    const i = Number(input.dataset.cue);
    if (clip.cues && clip.cues[i]) {
      clip.cues[i].text = input.value;
      const parts = String(input.value || '').trim().split(/\s+/).filter(Boolean);
      if (clip.cues[i].words && parts.length) {
        const start = clip.cues[i].start;
        const end = clip.cues[i].end;
        const step = (end - start) / parts.length;
        clip.cues[i].words = parts.map((w, k) => ({
          text: w,
          start: start + k * step,
          end: start + (k + 1) * step,
        }));
      }
    }
  }
}

function idSafe(id) { return id; }

function preventChrome(e) {
  const t = e.target;
  if (t.closest('input, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
}

async function getSharedFilesFromSw() {
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller && !navigator.serviceWorker.ready) {
    try { await navigator.serviceWorker.ready; } catch { return []; }
  }
  const worker = navigator.serviceWorker.controller || (await navigator.serviceWorker.ready).active;
  if (!worker) return [];
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve([]), 2000);
    ch.port1.onmessage = (ev) => {
      clearTimeout(timer);
      resolve((ev.data && ev.data.files) || []);
    };
    worker.postMessage({ type: 'get-shared-files' }, [ch.port2]);
  });
}

async function consumeIncomingShare() {
  const params = new URLSearchParams(location.search);
  if (!params.has('shared')) return;
  const files = await getSharedFilesFromSw();
  const video = files.find((f) => (f.type || '').startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(f.name || ''));
  if (video) await loadFile(video);
  history.replaceState({}, '', './');
}

function setupInstall() {
  const btn = $('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    show(btn, true);
    btn.textContent = 'Install';
  });
  btn.addEventListener('click', async () => {
    if (installEvent) {
      installEvent.prompt();
      await installEvent.userChoice.catch(() => {});
      installEvent = null;
      show(btn, false);
      return;
    }
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos) {
      $('iosTip').hidden = false;
      $('iosTip').textContent = 'On iPhone, tap Share, then Add to Home Screen.';
      show($('editor').hidden ? $('home') : $('editor'), true);
      // show tip on home if still there
      if ($('editor').hidden) {
        const tip = document.createElement('p');
        tip.className = 'note';
        tip.textContent = 'On iPhone, tap Share, then Add to Home Screen.';
        $('home').appendChild(tip);
      }
    }
  });
  window.addEventListener('appinstalled', () => show(btn, false));

  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  if (isIos && !standalone) {
    show(btn, true);
    btn.textContent = 'Install';
  }
}

function registerSw() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  navigator.serviceWorker.register('./sw.js').catch((err) => {
    console.warn('Service worker failed', err);
  });
}

function setup() {
  document.addEventListener('contextmenu', preventChrome);
  const add = () => $('fileInput').click();
  $('addVideoBtn').addEventListener('click', add);
  $('replaceBtn').addEventListener('click', add);
  $('fileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) loadFile(file);
    e.target.value = '';
  });
  $('findBtn').addEventListener('click', onFindMoments);
  $('addFromPlayheadBtn').addEventListener('click', addFromPlayhead);
  $('exportAllBtn').addEventListener('click', onExportAll);
  $('shareAllBtn').addEventListener('click', onShareAll);
  $('captionAllBtn').addEventListener('click', onCaptionAll);
  $('burnCaptionsToggle').addEventListener('change', (e) => {
    state.burnCaptions = !!e.target.checked;
  });
  $('playBtn').addEventListener('click', () => {
    const v = $('player');
    if (v.paused) { v.play(); $('playBtn').textContent = 'Pause'; }
    else { v.pause(); $('playBtn').textContent = 'Play'; }
  });
  $('player').addEventListener('timeupdate', syncPlayhead);
  $('player').addEventListener('loadedmetadata', applyCropPan);
  $('player').addEventListener('play', () => { $('playBtn').textContent = 'Pause'; });
  $('player').addEventListener('pause', () => { $('playBtn').textContent = 'Play'; });
  $('clipList').addEventListener('click', onListClick);
  $('clipList').addEventListener('input', onListInput);
  wirePlayerPan();
  window.addEventListener('resize', applyCropPan);
  setupInstall();
  registerSw();

  if ('launchQueue' in window && 'LaunchParams' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files || !params.files.length) return;
      const f = await params.files[0].getFile();
      if (f) await loadFile(f);
    });
  } else if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files || !params.files.length) return;
      const f = await params.files[0].getFile();
      if (f) await loadFile(f);
    });
  }

  consumeIncomingShare();
}


setup();

window.__jarvisClip = {
  getState() {
    return {
      duration: state.duration,
      width: state.width,
      height: state.height,
      pan: state.pan,
      clipCount: state.clips.length,
      keptCount: keptClips().length,
      clips: state.clips.map((c) => ({
        start: c.start,
        end: c.end,
        kept: c.kept,
        reason: c.reason,
        cueCount: (c.cues || []).length,
        cueText: (c.cues || []).map((q) => q.text),
      })),
      exportCount: state.exports.length,
      burnCaptions: state.burnCaptions,
      captionDevice: state.captionDevice,
      captionMs: state.captionMs,
    };
  },
  async getExportBuffers() {
    const out = [];
    for (const f of state.exports) {
      out.push({ name: f.name, type: f.type, size: f.size, buffer: await f.arrayBuffer() });
    }
    return out;
  },
  addClip(start, end) {
    const clip = clipModel({ start, end, reason: 'Added by hand', kept: true }, state.clips.length);
    state.clips.push(clip);
    renderClips();
    return clip.id;
  },
};
