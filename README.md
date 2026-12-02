# Jarvis Clip

A phone-first, installable web app for cutting a video already on your phone into short vertical clips. Published by **Hammer and Pixel Studios**.

**Open it: https://thefridgeunpluggedwpg.github.io/jarvis-clip/**

## How to use it with Ghost Downloader

Download in Ghost Downloader, then Share or Add video. Ghost Downloader pulls the VOD onto your phone; Jarvis Clip never downloads streams itself.

1. Install this app (Android: Install / Add to Home Screen; iPhone: Share, then Add to Home Screen).
2. Download the VOD in [Ghost Downloader](https://thefridgeunpluggedwpg.github.io/ghost-downloader/).
3. Share that file to Jarvis Clip, or tap **Add video** and pick it from Files / Downloads.
4. Tap **Find moments** (loudness estimates, not AI), keep or skip clips, then **Export all kept**.
5. Tap **Share clips** to send the batch yourself. Nothing is auto-posted.

Video and clips stay in the browser / your share sheet. No accounts. No upload to a server.

## The system: Ghost Scanner + Jarvis Clip

This repo holds one synchronized system — see [`BLUEPRINT.md`](BLUEPRINT.md).

- **Ghost Scanner web app** — paste a streaming page link or a magnet link, find the video behind it, download it onto the phone, then send it to Clip. Live at `https://thefridgeunpluggedwpg.github.io/jarvis-clip/ghost-scanner-web/` (source in `ghost-scanner-web/`). YouTube can't be pulled by any web page, and the app says so plainly.
- **Jarvis Clip** (this app) — cut what Scanner pulled into vertical clips.
- The Android Scanner source in `ghost-scanner/` is reference only — the web app is the shipping path.

## What v1.2 changes (2026-12-02)

- The clip browser now owns most of the screen: the player is smaller, the
  Find/Add buttons sit in a slim top bar, Caption/Export sit side by side in
  the bottom dock, and the clip list has a hard 180px floor so it can never
  collapse to a sliver again. Every menu keeps its buttons at the top and
  the bottom.
- Tapping Keep/Skip no longer jumps the list back to the top — your scroll
  position is kept across re-renders.

## What v1 does

- Opens a video file already on the phone
- Suggests 15–45s clips around loud moments, or lets you mark clips by hand
- 9:16 crop with a horizontal pan (GTA is widescreen)
- Optional burned-in title
- Batch export of every kept clip, then share or save the set
- Auto-captions on the device (Whisper tiny.en). The model downloads once (~40 MB) and is cached. Captions can be edited, then burned into the 9:16 export. Game audio and music will throw them off, so fix lines before you export.

## What v1 does not do

- It is not AutoClip and has no AI / Whisper / captions
- It does not download Twitch, YouTube, or Kick VODs
- It does not run a clipping channel or keep a server rendering for you
- It does not post to TikTok, YouTube Shorts, or Instagram
- Captions are automatic and often imperfect on GTA streams

## Install

- **Android / Chrome:** open the link, tap **Install**, or the browser menu, then Install app. After it’s installed, Share from Ghost Downloader or Files can open Jarvis Clip with the video.
- **iPhone / Safari:** open the link, tap **Share**, then **Add to Home Screen**. Web Share Target (Share into the app) is an Android feature; on iPhone use Add video and pick the file.

Export uses the same on-device approach as Jarvis Reel (Mediabunny + WebCodecs) and falls back to MediaRecorder if needed. It works best in current Android Chrome. iPhone Safari may or may not complete an MP4 export depending on the iOS version; if export can’t make MP4, the app says so.
