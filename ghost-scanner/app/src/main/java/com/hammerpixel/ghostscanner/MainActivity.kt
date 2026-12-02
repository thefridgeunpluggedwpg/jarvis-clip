package com.hammerpixel.ghostscanner

import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.LayoutInflater
import android.view.View
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.net.toUri
import java.util.LinkedHashSet

/**
 * Ghost Scanner — a minimal in-app browser that watches the network
 * traffic of the page you are on and lists every video file it sees.
 *
 * Why this exists: the official Ghost Downloader Android app has no
 * in-app browser. Paste a streaming-page link into it and it does a
 * plain HTTP fetch of that URL — it gets the page's HTML, never the
 * video, because the video is loaded afterwards by JavaScript as an
 * .mp4 / .m3u8 / .mpd stream (or a blob: URL). This app loads the page
 * in a real WebView, lets the video play, and sniffs the requests the
 * player actually makes.
 *
 * Honest limits (also in README.md — read before promising anyone
 * this downloads everything):
 *  1. DRM-protected streams (Widevine etc.) cannot be downloaded.
 *     The .mpd/.m3u8 will show up in the list, but the segments are
 *     encrypted and the download will be unplayable. That is by design
 *     of the site, not a bug in this app.
 *  2. blob: URLs cannot be intercepted as files. shouldInterceptRequest
 *     sees the underlying .m3u8/.mp4 fetch that feeds the blob, so the
 *     master playlist usually still appears — tap that instead.
 *  3. Some sites detect WebView and refuse to play, or serve a degraded
 *     page. The "Desktop site" switch swaps in a desktop Chrome
 *     user-agent, which gets past most WebView checks. If a site still
 *     refuses, it is doing fingerprinting beyond the user-agent string.
 *  4. Only requests the WebView itself makes are visible. A video that
 *     only loads after you press play will only appear after you press
 *     play. Use the Scan (reload) button to re-trigger all requests.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var addressBar: EditText
    private lateinit var foundList: LinearLayout
    private lateinit var foundCount: TextView
    private lateinit var emptyState: TextView
    private lateinit var desktopSwitch: Switch

    // LinkedHashSet = deduplicated, in first-seen order.
    private val foundVideos = LinkedHashSet<FoundVideo>()

    private val mobileUserAgent: String by lazy {
        WebSettings.getDefaultUserAgent(this)
    }
    private val desktopUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
            "AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/126.0.0.0 Safari/537.36"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        addressBar = findViewById(R.id.addressBar)
        foundList = findViewById(R.id.foundList)
        foundCount = findViewById(R.id.foundCount)
        emptyState = findViewById(R.id.emptyState)
        desktopSwitch = findViewById(R.id.desktopSwitch)

        setupWebView()

        findViewById<Button>(R.id.btnGo).setOnClickListener { loadFromAddressBar() }
        findViewById<Button>(R.id.btnBack).setOnClickListener { if (webView.canGoBack()) webView.goBack() }
        findViewById<Button>(R.id.btnForward).setOnClickListener { if (webView.canGoForward()) webView.goForward() }
        findViewById<Button>(R.id.btnReload).setOnClickListener { webView.reload() }
        findViewById<Button>(R.id.btnScan).setOnClickListener {
            // Re-running the page re-fires every media request, so
            // anything the player loads lazily shows up now.
            Toast.makeText(this, "Scanning — reloading page…", Toast.LENGTH_SHORT).show()
            webView.reload()
        }
        findViewById<Button>(R.id.btnClear).setOnClickListener {
            foundVideos.clear()
            renderFoundList()
            Toast.makeText(this, "Found list cleared", Toast.LENGTH_SHORT).show()
        }
        desktopSwitch.setOnCheckedChangeListener { _, isDesktop ->
            webView.settings.userAgentString =
                if (isDesktop) desktopUserAgent else mobileUserAgent
            // The user-agent only takes effect on the next navigation.
            webView.reload()
        }

        // Open a link shared/sent from another app straight in the scanner.
        val startUrl = intent?.data?.toString()
            ?: intent?.getStringExtra(Intent.EXTRA_TEXT)?.let { extractUrl(it) }
        if (!startUrl.isNullOrBlank()) {
            addressBar.setText(startUrl)
            webView.loadUrl(startUrl)
        } else {
            addressBar.setText(START_PAGE)
            webView.loadUrl(START_PAGE)
        }
    }

    private fun setupWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true // Streaming players need JS.
        settings.domStorageEnabled = true // Most players need local storage.
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.userAgentString = mobileUserAgent
        // Keep the site's login/session cookies so a video that needs
        // you to be signed in still plays (and its stream still shows).
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        webView.webViewClient = object : WebViewClient() {

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                sniff(request.url.toString())
                // Return null: let the request proceed normally. We are
                // only watching, never blocking or rewriting traffic.
                return null
            }

            @Deprecated("Deprecated in Java")
            override fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? {
                sniff(url)
                return null
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                // A direct tap on a video file link: catch it as a found
                // video instead of letting the WebView try to play it.
                if (isVideoUrl(url)) {
                    sniff(url)
                    return true
                }
                return false // Everything else loads in the WebView.
            }

            override fun onPageFinished(view: WebView, url: String) {
                addressBar.setText(url)
            }
        }
    }

    /** Record a URL as a found video if it looks like one. Thread-safe:
     *  shouldInterceptRequest runs on a background thread, so UI work
     *  is posted back to the main thread. */
    private fun sniff(rawUrl: String) {
        val url = rawUrl.substringBefore('#') // Strip fragments for matching.
        if (!isVideoUrl(url)) return
        val video = FoundVideo.fromUrl(url)
        synchronized(foundVideos) {
            if (!foundVideos.add(video)) return // Already listed.
        }
        runOnUiThread { renderFoundList() }
    }

    private fun isVideoUrl(url: String): Boolean {
        val lower = url.lowercase()
        // Strip the query string before checking the extension, so
        // "clip.mp4?token=abc" still matches.
        val path = lower.substringBefore('?')
        if (VIDEO_EXTENSIONS.any { path.endsWith(it) }) return true
        // Some CDNs hide the extension behind a path like
        // "/stream/12345/video" — catch those by content hint in the URL.
        if (lower.contains("/video/") && lower.contains("mime=video")) return true
        return false
    }

    private fun loadFromAddressBar() {
        var input = addressBar.text.toString().trim()
        if (input.isEmpty()) return
        if (!input.startsWith("http://") && !input.startsWith("https://")) {
            input = "https://$input"
        }
        webView.loadUrl(input)
        // Hide the keyboard; the page is what matters now.
        currentFocus?.clearFocus()
    }

    private fun renderFoundList() {
        foundList.removeAllViews()
        val count = foundVideos.size
        foundCount.text = "Found videos ($count)"
        emptyState.visibility = if (count == 0) View.VISIBLE else View.GONE
        val inflater = LayoutInflater.from(this)
        for (video in foundVideos) {
            val row = inflater.inflate(R.layout.item_found_video, foundList, false)
            row.findViewById<TextView>(R.id.videoTitle).text = video.displayName
            row.findViewById<TextView>(R.id.videoMeta).text = video.metaLine
            row.findViewById<Button>(R.id.btnDownload).setOnClickListener {
                downloadVideo(video)
            }
            row.findViewById<Button>(R.id.btnCopy).setOnClickListener {
                val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("video link", video.url))
                Toast.makeText(this, "Link copied", Toast.LENGTH_SHORT).show()
            }
            foundList.addView(row)
        }
    }

    /** Hand the direct stream/file URL to Android's DownloadManager.
     *  For .m3u8/.mpd this downloads the playlist file itself, NOT the
     *  video — see the note in FoundVideo. The user is told that in the
     *  row's meta line before they tap. For direct .mp4/.webm/.mov
     *  files this downloads the actual video. */
    private fun downloadVideo(video: FoundVideo) {
        if (video.isPlaylist) {
            Toast.makeText(
                this,
                "That's a playlist (.m3u8/.mpd) — it downloads the playlist file, " +
                    "not the video. Copy the link and use a playlist downloader, " +
                    "or look for a direct .mp4 in the list.",
                Toast.LENGTH_LONG
            ).show()
        }
        val request = DownloadManager.Request(video.url.toUri())
            .setTitle(video.displayName)
            .setDescription("Ghost Scanner download")
            .setNotificationVisibility(
                DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
            )
            .setDestinationInExternalPublicDir(
                Environment.DIRECTORY_DOWNLOADS,
                video.displayName
            )
            // Send the page's cookies along so a stream that needs a
            // logged-in session still downloads.
            .addRequestHeader(
                "Cookie",
                CookieManager.getInstance().getCookie(video.url) ?: ""
            )
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(false)
        val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        dm.enqueue(request)
        Toast.makeText(this, "Downloading ${video.displayName}", Toast.LENGTH_SHORT).show()
    }

    override fun onBackPressed() {
        // Back goes back in the browser history first; only exits the
        // app when there is no page history left.
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private fun extractUrl(text: String): String? {
        val match = Regex("https?://\\S+").find(text)
        return match?.value?.trimEnd('.', ',', ')')
    }

    companion object {
        private const val START_PAGE = "https://www.google.com"
        private val VIDEO_EXTENSIONS = listOf(
            ".mp4", ".webm", ".mov", ".mkv", ".avi",
            ".m3u8", // HLS playlist — see FoundVideo.isPlaylist
            ".mpd" // MPEG-DASH manifest — see FoundVideo.isPlaylist
        )
    }
}

/**
 * One video the scanner has seen on the wire. Kept deliberately dumb:
 * everything is derived from the URL string, because
 * shouldInterceptRequest does not hand us the response headers (so we
 * cannot see the real Content-Type or Content-Length).
 */
data class FoundVideo(
    val url: String,
    val displayName: String,
    val kind: String,
    val qualityHint: String
) {
    val isPlaylist: Boolean get() = kind == "HLS playlist (.m3u8)" || kind == "DASH manifest (.mpd)"

    val metaLine: String
        get() = buildString {
            append(kind)
            if (qualityHint.isNotEmpty()) append(" · ~$qualityHint")
            if (isPlaylist) append(" · playlist only, not the video itself")
            append("\n$url")
        }

    companion object {
        fun fromUrl(rawUrl: String): FoundVideo {
            val url = rawUrl.substringBefore('#')
            val cleanPath = url.substringBefore('?')
            val fileName = URLUtil.guessFileName(url, null, null)
                .takeIf { it.isNotBlank() } ?: cleanPath.substringAfterLast('/')

            val lower = cleanPath.lowercase()
            val kind = when {
                lower.endsWith(".m3u8") -> "HLS playlist (.m3u8)"
                lower.endsWith(".mpd") -> "DASH manifest (.mpd)"
                lower.endsWith(".mp4") -> "MP4 video"
                lower.endsWith(".webm") -> "WebM video"
                lower.endsWith(".mov") -> "MOV video"
                lower.endsWith(".mkv") -> "MKV video"
                else -> "Video stream"
            }

            // Quality hint, best effort from the URL only: CDNs often
            // encode it as 1080p / 720 / 1080 / 4k / 2160 in the path.
            // It is a hint, not a measurement — never shown as a fact.
            val qualityHint = when {
                Regex("(2160|4k|uhd)", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "2160p / 4K?"
                Regex("1440", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "1440p?"
                Regex("1080", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "1080p?"
                Regex("720", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "720p?"
                Regex("480", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "480p?"
                Regex("360", RegexOption.IGNORE_CASE).containsMatchIn(url) -> "360p?"
                else -> ""
            }

            return FoundVideo(url, fileName, kind, qualityHint)
        }
    }

    // Deduplicate by URL only: the same clip served with a different
    // token is the same video to the user, but a different URL to us.
    // Keeping equals/hashCode on `url` alone avoids listing the same
    // .mp4 twice when the player re-requests it.
    override fun equals(other: Any?): Boolean = other is FoundVideo && other.url == url
    override fun hashCode(): Int = url.hashCode()
}
