// Ghost Scanner — web app (v1).
// Paste a streaming page link or a magnet link. The app reads the page
// for the video files behind it and hands them to the phone's downloader,
// then to Jarvis Clip. Nothing is uploaded anywhere.
// Honest by design: YouTube can't be pulled by any web page, magnets need
// a torrent app, and .m3u8/.mpd are playlists, not videos.

const $ = (id) => document.getElementById(id);

const CLIP_URL = 'https://thefridgeunpluggedwpg.github.io/jarvis-clip/';
const PROXY = 'https://api.allorigins.win/raw?url=';
const FETCH_TIMEOUT_MS = 20000;

const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m3u8', '.mpd'];
const PLAYLIST_EXTS = new Set(['.m3u8', '.mpd']);

const TYPE_LABELS = {
  '.mp4': 'MP4 video',
  '.webm': 'WebM video',
  '.mov': 'MOV video',
  '.mkv': 'MKV video',
  '.avi': 'AVI video',
  '.m3u8': 'HLS playlist (.m3u8)',
  '.mpd': 'DASH manifest (.mpd)',
};

const state = {
  items: [],       // found files: {url, ext, label, playlist, hint, filename, downloaded}
  magnets: [],     // found magnets: {link, name, hash, trackers}
  scanning: false,
  scannedUrl: '',
};

let installEvent = null;

function show(el, on) {
  el.hidden = !on;
}

function setStatus(id, text) {
  $(id).textContent = text || '';
}

function stripQuery(u) {
  const q = u.indexOf('?');
  const h = u.indexOf('#');
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
  return cut === -1 ? u : u.slice(0, cut);
}

function extOf(url) {
  const path = stripQuery(url).toLowerCase();
  for (const ext of VIDEO_EXTS) {
    if (path.endsWith(ext)) return ext;
  }
  return '';
}

function classify(url) {
  const ext = extOf(url);
  if (!ext) return null;
  return {
    url,
    ext,
    label: TYPE_LABELS[ext] || 'Video',
    playlist: PLAYLIST_EXTS.has(ext),
    hint: qualityHint(url),
    filename: filenameOf(url),
    downloaded: false,
  };
}

function qualityHint(url) {
  const m = url.match(/(2160|4k|uhd|1440|1080|720|480|360)/i);
  if (!m) return '';
  const v = m[1].toLowerCase();
  if (v === '4k' || v === 'uhd' || v === '2160') return '4K';
  return `${v}p`;
}

function filenameOf(url) {
  try {
    const path = stripQuery(new URL(url).pathname);
    const last = decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
    if (last && last.includes('.')) return last;
  } catch {}
  const ext = extOf(url);
  return ext ? `video${ext}` : 'video';
}

function isYouTubeUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  if (host === 'youtu.be') return true;
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    return u.pathname === '/watch' || u.pathname.startsWith('/shorts') || u.pathname.startsWith('/embed');
  }
  return false;
}

function parseMagnet(link) {
  let params;
  try {
    params = new URL(link).searchParams;
  } catch {
    return null;
  }
  const xt = params.get('xt') || '';
  const hash = (xt.split(':').pop() || '').toUpperCase();
  const trackers = params.getAll('tr').length;
  return {
    link,
    name: params.get('dn') || (hash ? `Magnet ${hash.slice(0, 8)}…` : 'Magnet link'),
    hash,
    trackers,
  };
}

// Read a page's HTML for direct media files. Returns {items, magnets}.
// Pure function — no network — so it can be unit-tested on its own.
function extractMedia(html, base) {
  const found = new Map(); // dedupe key (path without query) -> item
  const magnets = new Map();

  const addUrl = (raw) => {
    if (!raw) return;
    raw = String(raw).trim();
    if (!raw || raw.startsWith('blob:') || raw.startsWith('data:')) return;
    if (raw.startsWith('magnet:?')) {
      const mag = parseMagnet(raw);
      if (mag && !magnets.has(mag.hash || mag.link)) magnets.set(mag.hash || mag.link, mag);
      return;
    }
    let abs;
    try {
      abs = new URL(raw, base).href;
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(abs)) return;
    const item = classify(abs);
    if (!item) return;
    const key = stripQuery(abs).toLowerCase();
    if (!found.has(key)) found.set(key, item);
  };

  let doc = null;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {}
  if (doc) {
    doc.querySelectorAll('video[src], video source[src], source[src], a[href], meta[property="og:video"], meta[property="og:video:url"]').forEach((el) => {
      addUrl(el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('content'));
    });
  }

  // Catch URLs embedded in scripts / JSON blobs in the page.
  const urlRe = /https?:\/\/[^\s"'<>`\\]+\.(?:mp4|webm|mov|mkv|avi|m3u8|mpd)(?:\?[^\s"'<>`\\]*)?/gi;
  for (const m of String(html).matchAll(urlRe)) addUrl(m[0]);
  const magRe = /magnet:\?[^\s"'<>`\\]+/gi;
  for (const m of String(html).matchAll(magRe)) addUrl(m[0]);

  const items = [...found.values()].sort((a, b) => {
    // Direct files first, playlists after — the thing you want is on top.
    if (a.playlist !== b.playlist) return a.playlist ? 1 : -1;
    return 0;
  });
  return { items, magnets: [...magnets.values()] };
}

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { redirect: 'follow', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function renderResults() {
  const list = $('foundList');
  list.innerHTML = '';
  show($('lede'), state.items.length === 0 && state.magnets.length === 0);

  for (const mag of state.magnets) {
    const li = el('li', 'found');
    li.append(
      el('p', 'found-type', `Magnet link${mag.trackers ? ` · ${mag.trackers} tracker${mag.trackers === 1 ? '' : 's'}` : ''}`),
      el('p', 'found-url', mag.name),
      el('p', 'found-note', 'Magnets need a torrent app on the phone. Opening the link hands it to the app — if nothing opens, install a free torrent client first.'),
    );
    const actions = el('div', 'found-actions');
    const open = el('a', 'btn-gold', 'Open in torrent app');
    open.href = mag.link;
    const copy = el('button', 'btn', 'Copy magnet');
    copy.type = 'button';
    copy.addEventListener('click', () => copyText(mag.link));
    actions.append(open, copy);
    li.append(actions);
    list.appendChild(li);
  }

  for (const item of state.items) {
    const li = el('li', 'found' + (item.downloaded ? ' downloaded' : ''));
    const type = el('p', 'found-type', item.label);
    if (item.hint) type.append(el('span', 'hint', item.hint));
    li.append(type);
    li.append(el('p', 'found-url', item.filename));
    if (item.playlist) {
      li.append(el('p', 'found-note', 'This is a playlist, not a video — downloading it saves the playlist file. Look for a direct .mp4 in the list, or copy the link for a playlist downloader.'));
    }
    const actions = el('div', 'found-actions');
    const dl = el('a', 'btn-gold', item.downloaded ? 'Downloaded ✓' : 'Download');
    dl.href = item.url;
    dl.setAttribute('download', item.filename);
    dl.rel = 'noopener';
    dl.addEventListener('click', () => {
      item.downloaded = true;
      li.classList.add('downloaded');
      dl.textContent = 'Downloaded ✓';
      updateSendButton();
      setStatus('batchStatus', `Saved ${item.filename} — Send to Clip when you're ready.`);
    });
    const copy = el('button', 'btn', 'Copy link');
    copy.type = 'button';
    copy.addEventListener('click', () => copyText(item.url));
    const clip = el('button', 'btn-ghost', 'Send to Clip');
    clip.type = 'button';
    clip.addEventListener('click', () => sendToClip(item));
    actions.append(dl, copy, clip);
    li.append(actions);
    list.appendChild(li);
  }

  updateSendButton();
}

function updateSendButton() {
  const ready = state.items.some((i) => !i.playlist);
  $('sendToClipBtn').disabled = !ready;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus('batchStatus', 'Link copied.');
    return;
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    setStatus('batchStatus', 'Link copied.');
  } catch {
    setStatus('batchStatus', 'Copy didn’t work — long-press the link to copy it.');
  }
  ta.remove();
}

function bestClipItem() {
  return state.items.find((i) => i.downloaded && !i.playlist)
    || state.items.find((i) => !i.playlist)
    || null;
}

async function sendToClip(item) {
  const target = item || bestClipItem();
  if (!target) {
    setStatus('batchStatus', 'Nothing to send yet — scan a page first.');
    return;
  }
  setStatus('batchStatus', `Sending ${target.filename} to Clip…`);
  try {
    const res = await fetchWithTimeout(target.url, FETCH_TIMEOUT_MS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const file = new File([blob], target.filename, { type: blob.type || 'video/mp4' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Ghost Scanner', text: target.filename });
      setStatus('batchStatus', 'Shared — pick Jarvis Clip and it opens with the video.');
      return;
    }
    throw new Error('share-unavailable');
  } catch (err) {
    if (err && err.name === 'AbortError') return; // user cancelled the share sheet
    // Fall back: open Clip and let the user pick the downloaded file.
    window.open(CLIP_URL, '_blank', 'noopener');
    setStatus('batchStatus', 'Clip is open — tap Add video there and pick the file you downloaded.');
  }
}

function renderYouTubeCard() {
  const list = $('foundList');
  list.innerHTML = '';
  show($('lede'), false);
  const card = el('li', 'info-card');
  card.append(
    el('h2', null, 'YouTube can’t be pulled by a web page'),
    el('p', null, 'YouTube blocks video downloads at the source, so no web page — this one included — can save a YouTube video. This app won’t pretend otherwise.'),
    el('p', 'muted', 'For the channel, stick to streamers who encourage clipping and work from VODs you already have on the phone.'),
  );
  list.appendChild(card);
  setStatus('resultNote', 'That’s a YouTube link — nothing to scan here.');
  setStatus('batchStatus', '');
  updateSendButton();
}

async function scan() {
  if (state.scanning) return;
  const raw = $('urlInput').value.trim();
  if (!raw) {
    setStatus('resultNote', 'Paste a page link or a magnet link first.');
    return;
  }
  state.scanning = true;
  state.scannedUrl = raw;
  state.items = [];
  state.magnets = [];
  $('scanBtn').disabled = true;
  show($('scanProgress'), true);
  $('scanBar').style.width = '25%';
  setStatus('scanStatus', 'Scanning…');
  setStatus('resultNote', '');
  setStatus('batchStatus', '');

  try {
    if (raw.startsWith('magnet:?')) {
      const mag = parseMagnet(raw);
      if (mag) state.magnets = [mag];
      renderResults();
      setStatus('resultNote', state.magnets.length ? 'Magnet link ready.' : 'That magnet link didn’t parse — check it and try again.');
      return;
    }

    if (isYouTubeUrl(raw)) {
      renderYouTubeCard();
      return;
    }

    if (classify(raw)) {
      state.items = [classify(raw)];
      renderResults();
      setStatus('resultNote', 'That’s already a direct video link — tap Download.');
      setStatus('batchStatus', '1 file found.');
      return;
    }

    let pageUrl;
    try {
      pageUrl = new URL(raw.startsWith('http') ? raw : `https://${raw}`).href;
    } catch {
      setStatus('resultNote', 'That doesn’t look like a link — check it and try again.');
      return;
    }

    setStatus('scanStatus', 'Fetching the page…');
    let html = '';
    let via = '';
    try {
      const res = await fetchWithTimeout(pageUrl, FETCH_TIMEOUT_MS);
      if (res.ok) {
        const type = (res.headers.get('content-type') || '').toLowerCase();
        if (type.startsWith('video/')) {
          state.items = [classify(res.url) || classify(pageUrl)].filter(Boolean);
          renderResults();
          setStatus('resultNote', 'That link went straight to a video file.');
          setStatus('batchStatus', '1 file found.');
          return;
        }
        html = await res.text();
        via = 'direct';
      }
    } catch {}
    if (!html) {
      setStatus('scanStatus', 'The site blocked a direct read — trying the mirror…');
      $('scanBar').style.width = '60%';
      try {
        const res = await fetchWithTimeout(PROXY + encodeURIComponent(pageUrl), FETCH_TIMEOUT_MS);
        if (res.ok) {
          html = await res.text();
          via = 'mirror';
        }
      } catch {}
    }
    if (!html) {
      setStatus('resultNote', 'Couldn’t read that page — the site blocks outside readers and the mirror couldn’t reach it either. Try opening the page in your browser, long-pressing its download button, copying that link, and pasting it here as a direct link.');
      renderResults();
      return;
    }
    $('scanBar').style.width = '85%';
    setStatus('scanStatus', 'Reading the page for videos…');
    const { items, magnets } = extractMedia(html, pageUrl);
    state.items = items;
    state.magnets = magnets;
    renderResults();
    if (!items.length && !magnets.length) {
      setStatus('resultNote', `No video files found on that page${via === 'mirror' ? ' (read through the mirror)' : ''}. The player may only build its link after you press play, or the button is driven by JavaScript — try Scan again, or paste the direct link from the button.`);
    } else {
      const files = items.filter((i) => !i.playlist).length;
      const lists = items.length - files;
      setStatus('resultNote', `Found ${files} video file${files === 1 ? '' : 's'}${lists ? ` and ${lists} playlist${lists === 1 ? '' : 's'}` : ''}${magnets.length ? ` and ${magnets.length} magnet${magnets.length === 1 ? '' : 's'}` : ''}.`);
      setStatus('batchStatus', files ? `${files} file${files === 1 ? '' : 's'} ready — Download one, then Send to Clip.` : 'Only playlists found — look for a direct .mp4, or copy a playlist link.');
    }
  } finally {
    state.scanning = false;
    $('scanBar').style.width = '100%';
    setTimeout(() => show($('scanProgress'), false), 250);
    $('scanBtn').disabled = false;
  }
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
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos) setStatus('batchStatus', 'On iPhone, tap Share, then Add to Home Screen.');
  });
  window.addEventListener('appinstalled', () => show(btn, false));
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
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
  $('scanBtn').addEventListener('click', scan);
  $('rescanBtn').addEventListener('click', scan);
  $('sendToClipBtn').addEventListener('click', () => sendToClip());
  $('urlInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') scan();
  });
  setupInstall();
  registerSw();
}

setup();

window.__ghostScanner = {
  extractMedia,
  classify,
  parseMagnet,
  isYouTubeUrl,
  VIDEO_EXTS,
};
