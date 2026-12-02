# Ghost Scanner — web app (v1)

Phone-first web app. Paste a streaming page link or a magnet link, scan
for the video files behind it, download them onto the phone, then send
them to Jarvis Clip. Nothing is uploaded. No account, no install.

Live: `https://thefridgeunpluggedwpg.github.io/jarvis-clip/ghost-scanner-web/`

## How it finds things

A web page can't read another site's page directly (the browser blocks
it — CORS), so the app fetches the page in order: direct fetch first;
if the site refuses, a free public CORS mirror (`api.allorigins.win`)
fetches it server-side and hands the HTML back. The app then reads the
HTML for `<video>` / `<source>` `src`, download `<a href>`s, `og:video`,
and any absolute URL ending in a video extension (`.mp4` `.webm`
`.mov` `.mkv` `.avi` `.m3u8` `.mpd`, query strings stripped first).
Relative links are resolved against the page URL. Results are
deduplicated by URL, direct files first, playlists after.

Test case: fullfightreplays.com — the page had a visible download
button and the old downloader still missed both videos. This app must
surface the file behind that button.

## The handoff to Clip

Each found file has **Download** (browser's own downloader, file lands
in Downloads), **Copy link**, and **Send to Clip**. Send to Clip tries
to fetch the file and share it straight into Jarvis Clip's share target;
if the site won't hand the file over directly, it opens Clip and tells
you to pick the downloaded file with Add video. The dock's Send to
Clip does the same for the first downloaded file.

## Honest limits

- **YouTube can't be pulled.** No web page can save YouTube files.
  The app says so on screen instead of pretending.
- **Magnets need a torrent app.** Opening one hands it to the phone's
  torrent client; if none is installed, the app says so.
- **`.m3u8` / `.mpd` are playlists, not videos.** Downloading one
  saves the playlist file. (v1.1: on-device HLS→MP4 via ffmpeg.wasm.)
- **DRM-protected streams can't be downloaded.** Encrypted segments
  stay encrypted. The app doesn't try to strip DRM.
- **A download button driven by JavaScript may hide its file.** If the
  page only builds the link after a click, the scan may miss it — the
  app says so and offers Scan again.

## Layout

Same rules as Jarvis Clip v1.2: top bar (paste + Scan) and bottom bar
(Scan again + Send to Clip), the found list owns most of the screen
with a 180px floor so it can never collapse to a sliver. Dark
charcoal/gold, no pink or purple.

## Files

- `index.html` — shell: topbar, scan bar, found list, dock
- `app.js` — scan, extract, download, share-to-Clip
  (`window.__ghostScanner` test hook: `extractMedia`, `classify`,
  `parseMagnet`, `isYouTubeUrl`)
- `app.css` — dark/gold theme
- `manifest.webmanifest` / `sw.js` — installable, cache
  `ghost-scanner-web-v1`

## The system

This is one half of the amalgamated system in `../BLUEPRINT.md`:
Scanner pulls → Clip cuts → channel publishes (consenting streamers
only). The Android source under `../ghost-scanner/` is reference only
— the web app is the shipping path, per Kyler's choice.
