# Ghost Scanner

A small Android app with a built-in web browser that **scans a streaming
page for videos as it plays** — then downloads them with one tap.

## Why this exists

The official Ghost Downloader Android app has no in-app browser. Paste a
streaming-page link into it and it does a plain HTTP fetch of that URL: it
gets the page's HTML, never the video, because the video is loaded
afterwards by JavaScript as an `.mp4` / `.m3u8` / `.mpd` stream (or a
`blob:` URL). The owner proved the videos are there — he downloaded two
from the same page by hand, first try, while Ghost Downloader missed
both. This app fixes the miss by loading the page in a real WebView and
watching the requests the player actually makes.

It is **not** a rebrand or a modified copy of Ghost Downloader. It is a
separate, tiny, single-purpose tool: browse → scan → download. No
account, no server, no analytics, nothing leaves the phone except the
page requests the site itself makes.

## How it works

1. Paste the streaming page link into the address bar and tap **Go**
   (or share/send a link from another app — Ghost Scanner opens it).
2. Press play on the video. The WebView runs the page's JavaScript
   like a normal browser, so the player loads its stream.
3. `WebViewClient.shouldInterceptRequest` sees every network request
   the page makes. Requests ending in `.mp4`, `.webm`, `.mov`, `.mkv`,
   `.avi`, `.m3u8` or `.mpd` (query strings stripped first) are added
   to the **Found videos** panel, deduplicated by URL, with a type
   label and a best-effort quality hint taken from the URL
   (`1080`, `720`, `4k` … — a hint, never a measurement).
4. Tap **Download** on a found video. Android's `DownloadManager`
   downloads it into the public **Downloads** folder, sending the
   page's cookies along so a stream that needs a logged-in session
   still downloads. **Copy link** copies the direct URL instead.
5. **Scan** reloads the page to re-trigger every media request (use it
   if a video only loads after you press play and nothing appeared).
   **Clear** empties the found list. **Desktop site** swaps in a
   desktop Chrome user-agent and reloads — see the limits below.

## Honest limits — read before expecting it to download everything

- **DRM-protected streams can't be downloaded.** If a site serves
  Widevine-encrypted DASH/HLS, the `.mpd`/`.m3u8` will still show up
  in the list, but the media segments are encrypted and the download
  will be unplayable. That is the site's protection working as
  designed, not a bug in this app. The app does not try to strip DRM.
- **`.m3u8` / `.mpd` are playlists, not videos.** Tapping Download on
  one downloads the playlist file itself. The app warns you with a
  toast when you do. For those, copy the link and feed it to a
  playlist downloader (or look for a direct `.mp4` in the found list —
  many players request both).
- **`blob:` URLs can't be intercepted as files.** A player that plays
  from a `blob:` URL never exposes a downloadable file URL. What the
  app *does* see is the underlying `.m3u8`/`.mp4` fetch that feeds
  the blob — tap that entry instead.
- **Some sites detect WebView and refuse to play**, or serve a
  degraded page. The **Desktop site** toggle defeats most WebView
  checks. If a site still refuses, it is fingerprinting beyond the
  user-agent string (e.g. checking for Chrome-only APIs), and no
  toggle in this app will fix that.
- **Only requests the WebView makes are visible.** A video that only
  loads after you press play only appears after you press play.
- `shouldInterceptRequest` does not hand us response headers, so the
  app cannot see the real `Content-Type` or `Content-Length`. Type
  and quality are derived from the URL only.
- Only use this on content you have the right to download (your own
  clips, Creative Commons, or sites that permit downloading). The app
  makes no judgement about that — you do.

## Building the APK (GitHub Actions — no local SDK needed)

This machine has no Java/Android SDK, so the build runs in the cloud.
The source lives in the `ghost-scanner/` folder of the
`thefridgeunpluggedwpg/jarvis-clip` repo (same repo as Jarvis Clip,
until it gets a repo of its own), with the workflow at
`.github/workflows/build-ghost-scanner-apk.yml`:

1. Push a change under `ghost-scanner/` to `main` (or run the workflow
   by hand from the Actions tab).
2. Open the repo on GitHub → **Actions** → **Build Ghost Scanner
   debug APK** → wait for the green check (a few minutes on first run
   while it downloads the SDK).
3. Click the finished run → **Artifacts** → download
   `ghost-scanner-debug-apk` → unzip it to get `app-debug.apk`.

The workflow uses Java 17 (Temurin), Gradle 8.5 and Android SDK 34, and
runs `gradle assembleDebug`. It needs no secrets and no signing key.
It uses the Gradle installed by the setup-gradle action, not
`./gradlew` — the repo carries the wrapper script and properties but
no wrapper jar (binary), so the wrapper can't bootstrap in the cloud.

## Installing on your phone

1. Send `app-debug.apk` to your phone (Drive, a chat message to
   yourself, USB — whatever you already use).
2. Tap it. Android will ask you to allow installs from that source
   **once** — allow it, then tap Install.
3. Open **Ghost Scanner**. No account, no setup.

To update later: push a new commit, download the new APK from
Actions, install over the top — your data is untouched (the app
stores nothing anyway).

## Project layout

```
ghost-scanner-app/
├── .github/workflows/build-ghost-scanner-apk.yml   Cloud build → debug APK artifact
├── app/
│   ├── build.gradle.kts             AGP 8.5.2, Kotlin 1.9.24, SDK 34
│   └── src/main/
│       ├── AndroidManifest.xml      INTERNET + download permissions
│       ├── java/com/hammerpixel/ghostscanner/MainActivity.kt
│       │                            WebView + sniffing + DownloadManager
│       └── res/
│           ├── layout/activity_main.xml      Address bar + WebView + found panel
│           ├── layout/item_found_video.xml   One found-video row
│           ├── values/colors.xml             Black/charcoal + white, no pink/purple
│           ├── values/themes.xml
│           └── drawable/                     Rounded shapes + vector app icon
├── build.gradle.kts / settings.gradle.kts
├── gradle/wrapper/gradle-wrapper.properties  Gradle 8.5
└── gradlew                        Minimal wrapper script
```

## Tech notes

- `minSdk 24` (Android 7.0), `targetSdk` / `compileSdk 34`.
  Java/Kotlin 17. AndroidX AppCompat + core-ktx only — no
  third-party network, media or analytics libraries.
- The WebView is destroyed in `onDestroy()`; back first walks the
  browser history, then exits the app.
- Cookies are accepted (including third-party) so a video that needs
  a signed-in session still plays — and the download request carries
  those cookies via `DownloadManager.addRequestHeader("Cookie", …)`.
- The found list is a `LinkedHashSet<FoundVideo>` keyed on URL, so
  the same clip re-requested by the player never appears twice.
