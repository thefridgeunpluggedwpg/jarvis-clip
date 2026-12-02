# Blueprint — Ghost Scanner + Jarvis Clip: one synchronized system

**Owner:** Kyler Kuehl, Hammer and Pixel Studios. **Status:** v1 build.
**Rule of the build:** Kyler articulates, JARVIS builds; Kyler phone-tests
until the human-side feel is real and looks pro. Nothing is called done
until his phone confirms it.

## 1. The one system

Two apps, one pipeline. Nothing is set in stone — names, branding and repos
may change freely. What matters is how it looks, feels, works, and how
humans feel about it.

```
PULL (Ghost Scanner web app)  →  CLIP (Jarvis Clip)  →  PUBLISH (YouTube channel)
   streaming page / magnet         moments, captions,      consenting streamers
   → file on the phone             9:16 export            only, paid on views
```

**Purpose 1 — home:** Kyler + Myleena pull anything instantly off the
internet (streaming site or magnet) onto the phone, then stream it on the TV.
**Purpose 2 — channel:** clip GTA 6 from streamers who *encourage*
clipping (e.g. Neon) and get paid on views.

## 2. The handoff (how the two halves synchronize)

The shared handoff is the **file itself plus the share sheet**:

1. Scanner finds a direct media file. The user taps **Download** — the
   file lands in the phone's Downloads via the browser's own downloader.
2. Scanner shows **Send to Clip**. That opens Jarvis Clip
   (`https://thefridgeunpluggedwpg.github.io/jarvis-clip/`) and the user
   picks the downloaded file with **Add video** — one tap, no retyping
   a link, no re-finding the moment.
3. Clip finds moments, captions, exports 9:16. The clip is shared from
   the phone to the channel. Nothing is auto-posted. Nothing is uploaded
   to any server by either app.

v1.1 addition (not built yet): a small `.clipjob.json` sidecar — source
URL, streamer name, campaign note — that Clip can read so the clip
carries its provenance with it.

## 3. App 1 — Ghost Scanner web app (THIS BUILD)

A phone-first web app. No install, no account, no server. One link,
updates are a refresh. Lives at
`https://thefridgeunpluggedwpg.github.io/jarvis-clip/ghost-scanner-web/`.

**Screens (top bar / big middle / bottom bar, every menu):**

- **Top:** wordmark + Install. Below it, the address bar: paste a page
  link or a magnet link, then **Scan**.
- **Middle (most of the screen):** the Found list. Each row: type label
  (MP4 video, WebM, HLS playlist, DASH manifest, Magnet), a quality
  hint from the URL when one is visible (`1080`, `720`, `4k` — a hint,
  never a measurement), **Download**, **Copy link**. Magnet rows show
  the name, hash and trackers, plus **Open in torrent app**.
- **Bottom:** status line (what it found, or the plain reason it found
  nothing) + **Send to Clip** + **Scan again**.

**How it finds things.** A web page cannot read another site's page
directly (the browser blocks it — CORS), so the app fetches the page
in this order: direct fetch first; if the site refuses, a free public
CORS mirror (`api.allorigins.win`) fetches it server-side and hands the
HTML back. The app then reads the HTML for: `<video>` / `<source>`
`src`, download `<a href>`s ending in a video extension, `og:video`,
and any absolute URL in the page ending in a video extension
(`.mp4` `.webm` `.mov` `.mkv` `.avi` `.m3u8` `.mpd`, query strings
stripped first). Relative links are resolved against the page URL.
Results are deduplicated by URL.

**Test case that must pass:** fullfightreplays.com — the page had a
visible download button and the old downloader still missed both
videos. The app must surface the file behind that button.

**Honest limits — shown in the app, not hidden:**

- **YouTube cannot be pulled.** No web page can save YouTube files;
  YouTube blocks it. The app says so on screen instead of pretending.
  (The YouTube-downloader-connector workaround was proposed and NOT
  adopted — YouTube stays out of the puller.)
- **Magnets need a torrent app.** The app hands the magnet link to the
  phone's torrent client. If none is installed, it says so plainly.
- **`.m3u8` / `.mpd` are playlists, not videos.** Downloading one
  downloads the playlist file. The row says so before the tap.
  (v1.1: on-device HLS→MP4 via ffmpeg.wasm.)
- **DRM-protected streams cannot be downloaded.** Encrypted segments
  stay encrypted. The app does not try to strip DRM.
- **A download button driven by JavaScript may hide its file.** If the
  page only builds the link after a click, the scan may miss it — the
  app says so and offers Scan again.
- Only use it on content you have the right to download.

**What it is not:** it is not Ghost Downloader (no in-app browser in
that app is exactly the bug), not a rebrand of it, and not an APK —
Kyler chose web app over APK ("much more simple to run and update").
The Android source stays in the repo under `ghost-scanner/` for
reference; it is not the shipping path.

## 4. App 2 — Jarvis Clip (already live, v1.2)

Live at `https://thefridgeunpluggedwpg.github.io/jarvis-clip/`.
v1.2 (2026-12-02): clip list owns most of the screen, top + bottom
action bars, scroll position kept across taps, Whisper on-device
captions, 9:16 export with burned-in captions.

**Opus gaps → Clip v1.3 (next, not this build):** moment ranking
(a simple local score: loudness peak + speech density + keyword hits),
a prompt box that filters by transcript keywords ("every time Neon
dies to a cop"), a facecam-over-gameplay streamer layout, and a batch
queue so a whole VOD can be worked in one sitting. Source: the
OpusClip reverse-engineering report
(`~/workspace/opus-clip-reverse-engineering-report.md`).

## 5. Money — the finding that sets the priorities

- Neon pays clippers **$40–$50 per 100k views** (~$1.4M to 303
  clippers in five weeks, Apr 2026). His Content Rewards campaigns
  ran at **$1.00 per 1k views** but all three had spent their budgets
  and paused by late Nov 2026 — there is no live one right now.
  His own program runs through Discord; Kick has one too.
- YouTube's **reused-content rule applies even WITH the creator's
  permission**, and YouTube Shorts itself pays only ~$0.03–$0.06
  per 1k views. The paid clipping campaign is the reliable pay path,
  not YouTube's own payouts. Priority: get into a live Neon campaign
  when one opens; the tooling just has to be ready.
- **Only clip streamers who encourage clipping.** Never just anyone.

## 6. UI / feel rules (Kyler's bar)

- If an interface gives Kyler the creeps or rubs him the wrong way,
  it will bother regular people too — his sensitivity catches what
  others only feel vaguely. Dial it in until it feels right to him.
- Dark theme (charcoal `#16130f`, gold `#e2b03a`), no pink, no purple.
- Buttons at the top AND the bottom of every menu; the browsing list
  owns most of the screen; big touch targets (48px); nothing the user
  has to scroll to reach.
- Plain language for failures. Never pretend a thing worked when it
  didn't. Never a spinner that lies.

## 7. Standing rules

- **No spending.** Only the subscriptions already held. No metered
  tools, no per-use costs. OpusClip itself is a *reference* ("the next
  subscription") — the build does not depend on buying it.
- Repos are whitewashed private versions. Never push upstream, never
  treat upstream as source of truth, keep licence credits intact.
- Ship path: this repo (`thefridgeunpluggedwpg/jarvis-clip`), GitHub
  Pages, direct-to-live on `main`. Service-worker cache names bump
  every release (`jarvis-clip-v7`, scanner `ghost-scanner-web-v1`, …)
  so an installed copy actually updates.
- Phone test is the gate. Kyler's real phone decides.

## 8. Build order

1. Blueprint (this file) — done first, built from second.
2. Scanner web app v1 (`ghost-scanner-web/`): paste link → found
   list → download → Send to Clip.
3. Phone test: fullfightreplays link first, then a magnet.
4. Clip v1.3 (ranking, prompt filter, streamer layout, queue).
5. v1.1 scanner: ffmpeg.wasm HLS→MP4, `.clipjob.json` sidecar,
   Neon campaign watch.
