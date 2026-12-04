# Marble ASMR

Drop in an MP3 or WAV and watch a glass marble bounce and roll down a wall of drums, wooden bars, cymbals and wire rails, landing on each one exactly when the song hits. Everything runs in one HTML file in your browser: no build step, no server, no uploads.

You can also render the result to a 60 fps MP4 (with your song's audio) frame by frame, so even a slow phone can produce a smooth video.

![status](https://img.shields.io/badge/runs%20on-GitHub%20Pages-blue) ![deps](https://img.shields.io/badge/dependencies-three.js%20r128%20%2B%20mp4--muxer-lightgrey)

## Try it

1. Open the page (for example `https://<you>.github.io/<repo>/`).
2. Tap **Choose audio file** and pick an MP3 or WAV, or tap **Try a demo melody**.
3. Tap the screen to pause. Tap the gear (⚙) for settings.

Audio only starts after a tap or click, which is a browser rule, not a bug.

## Features

- **Beat detection in the browser.** Multi-band spectral flux finds the strongest hits (at least 0.36 s apart). Low hits become drums, mid hits wooden bars, high hits cymbals.
- **Planned, collision-checked physics.** The whole track is planned before playback so every landing happens on the beat. Short gaps become hops across a staircase of pieces, long gaps become rolls down wire rails. The marble only lands on the top of a piece.
- **Detailed procedural materials.** Brushed metal, wood grain with pores and knots, lathe-turned bronze, woven drum heads, and a half-transparent glass marble with ribbons inside so you can see it spin.
- **Semi-transparent coloured glass marble.** Tinted glass with a Fresnel rim, a slowly shifting iridescent colour, bright ribbons inside, a dark ring and a coloured light focus on the wall where its shadow would be, and a studio environment for the reflections.
- **Marble speed setting.** Normal, Fast (2x), Very fast (3x, default) or Extreme (4x). It scales gravity and the drop between hits together, so the marble still lands on every beat but falls several times as far per hit. Wire rails are now steep drops (46 to 80 degrees), and hop speed, drop depth and rail use vary from hit to hit so the layout is not one repeating staircase.
- **Tuned for phones.** An iPhone-class tier (pixel ratio capped at 2, one shadow light, half-size textures, shaders compiled before the song starts) and an automatic resolution step-down if frames run slow.
- **Soft shadows on a flat wall.** The wall is a plain colour that slowly changes; only shadows are drawn on it.
- **Instrument filter.** Show everything, or only drums, only wooden bars, or only cymbals.
- **Render mode.** Frame-by-frame 60 fps H.264 + AAC MP4 at 1080p or 4K, portrait or landscape, with a 10-second test option.
- **Graphics setting.** Ultra (4096 shadow map, up to 2x pixel ratio) or Balanced (2048, 1.25x).

## Render mode

Open the settings, pick a resolution, optionally tick **Test render: first 10 seconds only**, and press **Render 60 fps video (MP4)**. If no song is loaded yet, it opens the file picker and renders the song you choose right away.

When the render finishes a dialog shows a preview with:

- **Download MP4**
- **Share / save to Photos** (uses the system share sheet where available, which is the reliable way to save on iPhone)
- **Download audio (WAV)** only when the browser cannot encode AAC

| Browser | Video | Audio in MP4 | Notes |
|---|---|---|---|
| Chrome / Edge (desktop and Android) | yes | yes | Best experience |
| Safari 16.4+ (macOS / iOS) | yes | only on versions with `AudioEncoder` | Otherwise you get a silent MP4 plus a WAV |
| Firefox | depends on version | usually no AAC encoder | Falls back to silent MP4 plus WAV |

Rendering is not real time. A 3-minute song at 1080p can take several minutes on a phone. Keep the tab open and the screen awake.

## Deploy on GitHub Pages

1. Put `index.html` in the root of the repository (or in `/docs`).
2. Repository **Settings → Pages → Build and deployment**: deploy from branch, pick the branch and folder.
3. Wait for the first deployment, then open the Pages URL.

The page loads two libraries from CDNs, so the visitor needs an internet connection:

- `three.js` r128 from cdnjs
- `mp4-muxer` 5.2.1 from jsDelivr (with an unpkg fallback), only needed for render mode

To make the page fully offline, download those two files into the repo and change the two `<script src>` tags. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Opening the file directly with `file://` usually works for playback but some browsers block the muxer or file APIs; use a local server.

## Repository layout

```
index.html          the entire app (HTML + CSS + JS)
README.md           this file
ARCHITECTURE.md     how the app works, in depth
AGENTS.md           rules and recipes for AI coding agents and new contributors
iOS-port-plan.md    plan for a native iOS version
```

## Known limitations

- The planner very rarely lets the marble clip a rail or piece on extremely irregular rhythms with many long gaps. Typical music is clean in headless tests.
- Very busy songs are thinned to the strongest hits so each hop has room to happen.
- Beat detection works on a mono mix and does not know about tempo or melody.
- Safari and Firefox may not be able to put audio in the rendered MP4 (see the table above).
- Transparent glass is drawn with alpha blending plus a reflection layer, not true refraction.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): pipeline, data structures, physics, rendering, render mode, testing.
- [AGENTS.md](AGENTS.md): conventions, invariants, recipes and a checklist for anyone (human or AI) changing the code.
- [iOS-port-plan.md](iOS-port-plan.md): a staged plan for a native iPhone app.

## License

No license has been chosen yet. Add a `LICENSE` file before sharing the code publicly. Your own music files stay on your device and are never uploaded.