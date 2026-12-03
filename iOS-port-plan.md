# iOS port plan

A staged plan for turning the Marble ASMR web app into a native iPhone (and iPad) app. It explains why, compares the options, recommends one, maps every part of the current code to an iOS equivalent, and lays out milestones, tests, risks and open questions.

> Status: planning document. Nothing here is built yet. API names and OS-version statements reflect general knowledge of Apple's frameworks and **must be verified against current documentation** when each milestone starts (they change often, SceneKit's future in particular).

## Contents

1. [Why port, and what "done" means](#1-why-port-and-what-done-means)
2. [Options considered](#2-options-considered)
3. [Recommendation](#3-recommendation)
4. [Target architecture](#4-target-architecture)
5. [Mapping the web code to Swift](#5-mapping-the-web-code-to-swift)
6. [Audio: decode, playback, clock](#6-audio-decode-playback-clock)
7. [Analysis and planner port (the core)](#7-analysis-and-planner-port-the-core)
8. [Rendering](#8-rendering)
9. [Video export](#9-video-export)
10. [UI and UX](#10-ui-and-ux)
11. [Parity testing strategy](#11-parity-testing-strategy)
12. [Performance budgets](#12-performance-budgets)
13. [Project structure and tooling](#13-project-structure-and-tooling)
14. [Milestones and estimates](#14-milestones-and-estimates)
15. [Risks and mitigations](#15-risks-and-mitigations)
16. [App Store, privacy and legal](#16-app-store-privacy-and-legal)
17. [Stopgap: wrap the web app](#17-stopgap-wrap-the-web-app)
18. [Open questions](#18-open-questions)
19. [Acceptance checklist](#19-acceptance-checklist)

---

## 1. Why port, and what "done" means

### 1.1 Motivation

The web version works, but on iPhone it has structural problems that a native app solves:

- **Export reliability.** MP4 export depends on WebCodecs. Safari support has been uneven (video encoding arrived before audio encoding), downloads must be user-initiated, and memory limits for in-memory muxing are tight. A native app uses `AVAssetWriter`, hardware encoders and the Photos library.
- **Performance and heat.** Long renders and Ultra shadows push a mobile browser hard. Native Metal rendering and thermal monitoring give headroom and control.
- **Audio.** Native audio gives proper background playback, route handling and an exact audio clock.
- **Import.** Files app, share sheet "Open in", and (for DRM-free tracks) the music library.
- **Presence.** An App Store listing, haptics, widgets/Shortcuts later.

### 1.2 Goals

1. Feature parity with the web app: import audio, detect hits, plan the run, play it with synchronised audio, instrument filter, graphics quality, 10-second test render, full render.
2. **Visual parity** with the web version (same layout for the same song) so videos made on web and iOS are interchangeable.
3. **Reliable export**: 1080×1920 and 3840×2160 at 60 fps with AAC audio, saved to Photos or shared.
4. A stable 60 fps live view on iPhone 12 or newer; graceful degradation below that.

### 1.3 Non-goals (v1)

- Accounts, cloud sync, social features.
- Streaming-service integration or any DRM circumvention.
- Android (a separate effort; the shared logic is documented well enough to port).
- Editing the generated layout by hand.

### 1.4 Definition of done

The acceptance checklist in [section 19](#19-acceptance-checklist) passes on at least an iPhone 12, a current-generation iPhone, and an iPad.

## 2. Options considered

| Option | Summary | Pros | Cons |
|---|---|---|---|
| **A. PWA (status quo)** | Keep the web app, "Add to Home Screen" | Zero extra code | Same export problems, no Photos save, no background audio control |
| **B. WKWebView wrapper** | Native shell hosting `index.html`, bridge for file import and export | Fastest path to the App Store, reuses all code | WebCodecs availability depends on OS version; still browser-class performance; bridging large video buffers is awkward |
| **C. Native Swift + SceneKit/RealityKit/Metal** | Re-implement core in Swift, render natively | Best performance, reliable export, full OS integration | Largest effort; must keep parity with the web version |
| **D. Cross-platform engine (Unity/Godot/Flutter)** | One codebase for several platforms | Possible Android reuse | Heavy runtime, awkward audio analysis and video export, another toolchain |

Decision drivers, in priority order: export reliability, visual parity, development cost, long-term maintainability.

## 3. Recommendation

**Build option C, native Swift, in two layers, with option B as an optional stopgap.**

- A pure-Swift **core package** (`MarbleCore`): analysis, planner, timeline evaluation. No UI, no graphics. It is a direct, test-covered port of the JavaScript and is where parity is won or lost.
- A **renderer** behind a protocol (`SceneRenderer`), first implemented with **SceneKit** for speed to parity, replaceable by a **Metal** renderer (or RealityKit) later. This isolates the biggest platform risk (Apple has signalled that SceneKit is in maintenance mode; confirm the current state before committing).
- A **SwiftUI** app shell and an **AVFoundation** export pipeline.

Rationale: the hard, valuable logic (beat detection and collision-free planning) is deterministic maths that ports cleanly and can be verified against the web implementation. Rendering is replaceable. Export is the main reason to go native and gets first-class treatment.

If the team needs something in the store quickly, ship the stopgap in [section 17](#17-stopgap-wrap-the-web-app) while the native app is built.

## 4. Target architecture

```
┌────────────────────────────────────────────────────────────┐
│ MarbleApp (SwiftUI)                                         │
│  HomeView · PlayerView · SettingsSheet · ExportSheet        │
│  AppModel (ObservableObject / @Observable)                  │
└───────────────┬───────────────────────────┬────────────────┘
                │                           │
        ┌───────▼───────┐           ┌───────▼────────┐
        │ MarbleCore    │           │ MarbleExport    │
        │ AudioLoader   │           │ OfflineRenderer │
        │ OnsetDetector │           │ AssetWriter     │
        │ Planner       │           │ AudioMixer      │
        │ Timeline      │           └───────┬────────┘
        └───────┬───────┘                   │
                │ plan (ev, segs, rails)    │
        ┌───────▼───────────────────────────▼───────┐
        │ MarbleRender                               │
        │ protocol SceneRenderer                     │
        │   SceneKitRenderer  (v1)                   │
        │   MetalRenderer     (later, optional)      │
        │ TextureFactory · Materials · CameraRig     │
        └────────────────────────────────────────────┘
```

Key principle carried over from the web app: **everything visual is a pure function of song time `T`**. The live view gets `T` from the audio engine's clock; the exporter gets `T = -1.6 + frame/60`. The renderer never integrates time itself.

Data flow:

1. `AudioLoader` decodes the file to mono and stereo `Float32` PCM.
2. `OnsetDetector` produces `[Onset]`.
3. `Planner` produces a `Plan` (`pieces`, `segments`, `rails`, `duration`) for a given corridor half-width `xb` and instrument filter.
4. `Timeline` evaluates a `Plan` at time `T` and returns `MarbleState` (position, rotation angle, velocity).
5. `SceneRenderer.update(plan:state:time:dt:)` mutates nodes; `render()` draws.

## 5. Mapping the web code to Swift

| Web (`index.html`) | iOS | Notes |
|---|---|---|
| `mul(seed)` (mulberry32) | `struct Mulberry32` | Use `UInt32` with wrapping operators; replicate `Math.imul` with `&*`. Add test vectors from JS |
| `fft` | `vDSP` real FFT (`vDSP_fft_zrip` or the newer `vDSP.FFT`) | Match scaling; the detector only cares about relative magnitudes but parity tests need a fixed convention |
| `analyze` | `OnsetDetector.analyze(pcm:sampleRate:)` | Same frame size, hop, band edges, weights, thresholds |
| `sdBox`, `fl`, `chk`, `pathBad`, `bounce`, `motion`, `build` | `Planner` struct with pure functions | Straight port; keep names to ease review |
| `ev[]`, `segs[]`, `rails[]` | `[Piece]`, `[Segment]` (enum), `[RailRect]` | `Segment` as `enum { flight(...), roll(...) }` |
| `frame(T, dt, live)` | `Timeline.state(at:)` + `SceneRenderer.update` | Split pure maths from scene mutation |
| `cull(y)` | Node pool manager | Keep the vertical window; pool nodes to avoid allocations |
| `cvs(...)` textures | `TextureFactory` using `CGContext` or pre-baked assets | See [8.4](#84-textures) |
| `mats(e)` materials | `Materials` factory | Per-piece emissive colour |
| `calcCam`, `resize` | `CameraRig` | Same formulas |
| `click(e)` | `ClickSynth` (pre-generated buffers) | Three tones by type, ~140 ms decay |
| `renderVideo` | `OfflineRenderer` + `AssetWriter` | Section 9 |
| Settings card | SwiftUI sheet | Section 10 |
| `showOut` | `ShareLink` / `UIActivityViewController` + Photos save | Section 9.6 |

## 6. Audio: decode, playback, clock

### 6.1 Decoding

- Use `AVAudioFile` (or `AVAssetReader` for formats `AVAudioFile` dislikes) to read into `AVAudioPCMBuffer` as 32-bit float, deinterleaved.
- Downmix to mono for analysis; keep stereo for playback and export.
- Reject DRM-protected assets (Apple Music downloads) with a clear message; they cannot be read.
- Long files: decode in chunks on a background actor and report progress; do not hold two full copies if memory is tight (a 10-minute 44.1 kHz stereo float buffer is about 212 MB).

### 6.2 Playback

- `AVAudioEngine` with an `AVAudioPlayerNode` and a mixer; schedule the buffer (or a file segment for long tracks).
- Audio session category `.playback` (so the silent switch does not mute it); activate on user action. Handle interruptions (calls, Siri) and route changes (unplugging headphones pauses).
- Click blips: pre-render three short `AVAudioPCMBuffer`s (170, 640, 1900 Hz plus a 900 Hz one for the hidden piece) and schedule them on a second `AVAudioPlayerNode` at hit times, or trigger on the render callback. Respect the "soft clicks" setting.

### 6.3 The clock

The view must follow the audio, not the display link. Use the player node's sample time:

```
T = (playerTime.sampleTime / sampleRate) - 1.6        // pre-roll
```

Obtain `playerTime` via `playerNode.playerTime(forNodeTime: playerNode.lastRenderTime!)`, and subtract output latency (`AVAudioSession.sharedInstance().outputLatency` plus `ioBufferDuration`) so what you see matches what you hear. Smooth with a small low-pass filter to avoid jitter between display frames. Pausing the node freezes `T`.

The 1.6 s pre-roll is implemented by scheduling the audio to start 1.6 s after the node starts (or by starting the visual clock 1.6 s early).

## 7. Analysis and planner port (the core)

### 7.1 Principles

- Port, then verify, then optimise. First pass is a literal translation.
- Use `Double` for planning (JavaScript numbers are doubles) so results match to many decimals.
- All randomness through `Mulberry32(seed: 7)`, consumed in exactly the same order as the JavaScript.
- Keep functions pure: `Plan = Planner.build(onsets, xb, instrumentFilter)`.

### 7.2 Detector details to preserve

- Frame 1024, hop 256, Hann window, mono mix of two channels.
- Band edges 40, 80, 120, 170, 250, 350, 500, 700, 1000, 1500, 2200, 3200, 4500, 6500, 9000, 13000 Hz converted to bins by `round(hz / (sr / N))`, forced strictly increasing.
- `cur[k] = log1p(mean(|X|) * 30)`; flux against `max(prev1, prev2)`.
- Groups: bands 0..3 low, 4..9 mid, 10..14 high. Per-group normalisation by mean. Weights `0.9 / 1.0 / 0.7`.
- Candidate: local maximum within ±(25 ms) and above `avg(±0.4 s) * 1.4 + 0.6`.
- Type by group maxima within ±3 frames with weights `[1, 0.8, 0.6]`.
- Time `t = (f * hop + 0.4 * N) / sr`.
- Greedy strongest-first selection with a 0.36 s minimum spacing.

Vectorise the per-frame band sums with `vDSP`; the arithmetic stays the same. Expect small floating-point differences versus JavaScript because of FFT implementation details; parity tests use tolerances (section 11).

### 7.3 Planner details to preserve

- Constants: `R = 0.42`, `G = 18`, `ZM = 2.2`, `PADH`, `PW`, `REST`, `ALP`.
- Hop stage candidate drops, flip rule, energy cap `0.85`, clamp `ny >= 0.35`.
- Rail stage: 41 angles in `[-0.9, 0.9]`, kick 1.2, extra delays `[0, .12, .25, .4]` × slopes `ALP`, `pathBad` acceptance, direction flip when the end leaves the corridor.
- Rail geometry: centre line 0.37 below the marble centre, overhang 0.3 / 0.12, exit lift 0.9 along the normal, chain drop 0.45 s.
- `pl.slice(-80)` window for collision tests.

### 7.4 Data model

```swift
struct Onset { var t: Double; var type: Int; var a: Double }

struct Piece {
    var t: Double; var type: Int; var a: Double
    var x: Double; var y: Double          // marble centre at impact
    var nx: Double; var ny: Double        // surface normal
    var th: Double                        // rotation about z
    var vx: Double; var vy: Double; var w: Double
    var hidden: Bool
    var colorIndex: Int
}

enum Segment {
    case flight(t0: Double, t1: Double, x: Double, y: Double, vx: Double, vy: Double, a0: Double, w: Double)
    case roll(t0: Double, t1: Double, x: Double, y: Double, tx: Double, ty: Double,
              v0: Double, a: Double, a0: Double, dir: Double)
}

struct RailRect { var cx, cy, th, w, t: Double }

struct Plan { var pieces: [Piece]; var segments: [Segment]; var rails: [RailRect]; var duration: Double }
```

`Timeline` keeps an index that only moves forward during playback and uses binary search when seeking (a feature the web version does not have but the native one can add).

## 8. Rendering

### 8.1 Renderer protocol

```swift
protocol SceneRenderer {
    func configure(size: CGSize, quality: Quality)
    func load(plan: Plan)
    func update(state: MarbleState, time: Double, dt: Double)
    func draw(to target: RenderTarget)      // view for live, texture/pixel buffer for export
}
```

Everything above this protocol is renderer-agnostic and unit-testable.

### 8.2 SceneKit v1 mapping

| Web | SceneKit |
|---|---|
| Wall `MeshBasicMaterial` | Plane with a `constant`-lighting material, `isDoubleSided` false |
| Shadow catcher `ShadowMaterial` | Plane in front using `writesToDepthBuffer`/`blendMode` and a shadow-only approach: either a material with `lightingModel = .constant` and `shaderModifiers` reading the shadow term, or render the wall lit by the directional light only (ambient 0) and tint shadows. Spike this first |
| `DirectionalLight` with VSM | `SCNLight(.directional)` with `castsShadow`, `shadowMapSize`, `shadowRadius`, `shadowSampleCount`, `shadowMode = .deferred` |
| `MeshStandardMaterial` / Physical | `SCNMaterial` with `.physicallyBased` |
| Emissive flash | `material.emission.intensity` |
| Marble glass | Body with `transparency`, additive reflection shell via `blendMode = .add`, opaque core using a `transparent` texture with alpha cutoff (`transparencyMode`/`shaderModifiers`) |
| Environment PMREM | `scene.lightingEnvironment.contents` with a small generated equirectangular image |
| ACES tone mapping | Camera `wantsHDR`, tone mapping set on the camera; tune exposure to match |

Spike items (week 0 of the renderer milestone): soft long shadows that look like the web version, wall unlit with shadows only, additive reflection shell. If SceneKit cannot match, go straight to the Metal renderer.

### 8.3 Metal renderer (later or instead)

A custom renderer is small for this scene: instanced piece meshes, a handful of PBR materials, one directional light, a shadow map with blur, a transparent marble. Benefits: deterministic offline rendering to textures, full control over shadow softness, no dependency on a maintenance-mode framework. Cost: shaders and a PBR implementation. Use the same `SceneRenderer` protocol and compare screenshots against the SceneKit version.

### 8.4 Textures

The web app draws seven procedural textures with a seeded generator. Two approaches:

1. **Generate at launch** with Core Graphics and the same seeded RNG (needs a precise port of the drawing calls; small differences in anti-aliasing are acceptable).
2. **Bake once** from the web version (export each canvas as PNG at 2048 px) and ship them in an asset catalog. Recommended: identical look, no start-up cost, easy to update.

Provide matching bump/normal maps (convert the bump heightfield to a normal map offline).

### 8.5 Camera and layout

Port `calcCam` exactly (FOV 48°, `D`, `xb`, follow dead zone ±2.2 and the adaptive rate). Because `xb` depends on the aspect ratio, **the plan must be rebuilt when the viewport aspect changes** (rotation, iPad split view, export size). Planning is fast enough to do on rotation.

### 8.6 Quality tiers

| Tier | Shadow map | Scale | MSAA | Intended for |
|---|---|---|---|---|
| Balanced | 2048 | 1.0 to 2x of points | 2x | default on iPhone |
| Ultra | 4096 | native | 4x | newer devices and export |
| Export | 4096 | exact pixels | 4x or supersample 2x | always |

Select a default from the device model and `ProcessInfo.thermalState`; drop to Balanced when thermal state is `.serious` or worse.

## 9. Video export

### 9.1 Pipeline

```
OfflineRenderer (Metal texture per frame)
        │  CVMetalTextureCache → CVPixelBuffer (IOSurface-backed)
        ▼
AVAssetWriterInputPixelBufferAdaptor ──► AVAssetWriter (.mp4)
AVAssetWriterInput (AAC) ◄── AudioMixer (stereo float, click blips mixed in)
```

### 9.2 Video settings

- Codec: H.264 High (`AVVideoCodecType.h264`) for compatibility, HEVC as an option for smaller files at 4K.
- Sizes: 1080×1920, 1920×1080, 2160×3840, 3840×2160.
- Frame rate: 60. Timestamps `CMTime(value: frame, timescale: 60)`.
- Bitrate: start from `width × height × 60 × 0.3` bits per second (about 37 Mbit/s at 1080p60) and expose a quality slider later.
- Colour: sRGB/Rec.709 tags set on the writer so colours match the preview.

### 9.3 Frame loop

For each frame: compute `T = -1.6 + frame / 60`, call `timeline.state(at: T)` and `renderer.update(..., dt: 1/60)`, draw into a pooled pixel buffer, append when `isReadyForMoreMediaData` is true (use `requestMediaDataWhenReady`). Never block the main thread; run on a dedicated queue and publish progress via an `AsyncStream`.

The renderer's smoothing state (camera, wall colour, flash) advances with the fixed `dt`, which keeps exports deterministic and equal to the web version's.

### 9.4 Audio

- Mix the decoded stereo buffer with the click blips at each hit time (same frequencies and decay as live), write to an `AVAssetWriterInput` using AAC (256 kbit/s) from PCM `CMSampleBuffer`s, offset by the 1.6 s pre-roll.
- Alternative: `AVAudioEngine` in **manual rendering mode** to produce the mix offline, which also lets the app apply the same limiter as live playback.

### 9.5 Test render

Keep the 10-second option: 600 frames and 8.4 s of audio. It must complete in a predictable time and is the first thing to run after any renderer change.

### 9.6 Delivering the file

- Save to Photos with `PHPhotoLibrary` using add-only authorisation (`NSPhotoLibraryAddUsageDescription`).
- Share with `ShareLink` or `UIActivityViewController` for Files, AirDrop, Messages and social apps.
- Write to the temporary directory first; delete on completion or after the user dismisses the sheet. Show free disk space before starting (a long 4K render can be several GB).

### 9.7 Robustness

- Keep the screen awake while exporting (`UIApplication.shared.isIdleTimerDisabled = true`) and explain why. Backgrounding suspends GPU work; either pause and resume cleanly or warn the user. A `UIApplication.beginBackgroundTask` extends execution only briefly.
- Monitor `ProcessInfo.thermalState`; slow down or pause when it reaches `.serious`, and tell the user.
- Handle low memory warnings by releasing caches; never hold more than a few pixel buffers.
- Cancel button that stops cleanly and deletes the partial file.
- Resume is out of scope for v1.

## 10. UI and UX

### 10.1 Screens

1. **Home**: large Import button, Try demo, recent tracks (file bookmarks, not copies), Settings.
2. **Player**: full-screen render view, progress bar at the bottom edge, tap to pause, a floating gear for the settings sheet.
3. **Settings sheet**: instruments (all, drums, bars, cymbals), graphics tier, soft clicks, haptics, reduce motion, export section.
4. **Export sheet**: resolution picker, 10-second test toggle, estimated size and time, progress with cancel, result preview with Save to Photos and Share.

### 10.2 Import

- `UIDocumentPickerViewController` (`UTType.audio`, `.mp3`, `.wav`), security-scoped bookmarks for recents.
- Optional "Open in" support via document types in `Info.plist`.
- Music library import only for assets with `assetURL != nil` (DRM-free); otherwise explain.

### 10.3 Haptics (optional)

`CoreHaptics` transient taps on hits, scaled by `a` and heavily rate-limited; a toggle in settings. Off by default to protect battery and respect ASMR preferences.

### 10.4 Accessibility

- VoiceOver labels for every control; the render view is hidden from accessibility but a text status ("Playing, 1:12 of 3:40") is exposed.
- Dynamic Type for the settings UI.
- **Reduce Motion**: slow the camera follow rate and lower the dead-zone responsiveness.
- **Reduce flashing**: lower the emissive flash intensity (`2.6` multiplier) when the user prefers less flashing.
- Do not rely on colour alone for any control state.

### 10.5 Localisation

String catalog from day one (English first). Keep strings short, plain and consistent with the web wording.

## 11. Parity testing strategy

Parity with the web version is the central quality bar. The approach is **golden files**.

### 11.1 Dump from the web app

Add (in the web code) a debug function that serialises `onsets`, `ev`, `segs`, `rails` and `dur` to JSON for a given audio buffer and `xb`. Use a fixed set of test inputs:

- the demo melody (generate the PCM deterministically; the demo uses a seeded-style sine noise in tests rather than `Math.random`),
- three real tracks in different genres (royalty-free or self-produced),
- synthetic onset sequences with extreme gaps (the stress cases).

Store them under `Tests/Golden/*.json` in the iOS repository.

### 11.2 Compare in Swift

| Stage | Assertion | Tolerance |
|---|---|---|
| PRNG | first 1000 outputs equal | exact |
| Analysis | same onset count; each time within ±8 ms; same `type` for at least 98 % | tolerance due to FFT differences |
| Planner (given the same onsets) | piece positions, velocities, rails | `1e-6` |
| Timeline | marble position at 1000 random times | `1e-6` |
| Collision harness | zero penetrations on the demo; stress baseline not worse than the web (about 3 to 5 %) | exact on the demo |

If analysis differs slightly, feed the **web** onsets into the Swift planner in tests so planner parity is not hidden by detector noise.

### 11.3 Visual comparison

Render the same frames (at `T` values from the golden files) in the web app and in the iOS renderer and compare with a perceptual metric (SSIM or a simple mean-error with a generous threshold). Differences in shadow softness and anti-aliasing are expected; layout, colours and silhouettes must match.

### 11.4 Other tests

- **Unit**: geometry helpers, segment evaluation, vertical window culling.
- **Performance**: `XCTest.measure` for analysis (4-minute file) and planning.
- **UI**: import flow, settings persistence, export cancel.
- **Soak**: 30-minute playback with memory graph; export of a 6-minute song at 4K on a device while monitoring thermals.

## 12. Performance budgets

| Item | Budget | Notes |
|---|---|---|
| Analysis, 4 min stereo 44.1 kHz | under 3 s on A14 | vDSP; run off the main actor |
| Planning, 4 min | under 0.5 s | repeat on rotation |
| Live frame time | under 8 ms (120 Hz capable), hard cap 16 ms | Balanced tier |
| Live memory | under 300 MB | including decoded audio |
| Export, 1080p60, 3 min | under real time ×3 on A15 or newer | depends on shadow cost |
| Export disk | warn when free space is under estimated size × 1.5 | |
| Thermal | no sustained `.serious` in a 5-minute export | adaptive quality |

ProMotion: set `CADisableMinimumFrameDurationOnPhone` and let the view run at the display's maximum, since everything is time-based and frame-rate independent.

## 13. Project structure and tooling

```
MarbleASMR/
  MarbleASMR.xcodeproj
  App/                     SwiftUI app target
  Packages/
    MarbleCore/            analysis, planner, timeline (pure Swift, no UIKit)
      Sources/MarbleCore
      Tests/MarbleCoreTests
      Tests/Golden/*.json
    MarbleRender/          SceneRenderer, SceneKit/Metal backends, textures
    MarbleExport/          offline renderer, writer, mixer
  Resources/
    Textures/*.png         baked from the web app
  Tools/
    dump-web-plan.md       how to produce golden files from index.html
```

- Swift 5.9+ or 6 with strict concurrency; Swift Package Manager only, no third-party dependencies.
- Minimum deployment: iOS 16 (or 17 if SwiftUI features justify it); verify the device support matrix against current share.
- CI: build and run `MarbleCore` tests on every commit (they run on macOS without a simulator); nightly run of render snapshot tests on a Mac with a GPU.
- Lint with SwiftLint and format with swift-format if the team uses them.

## 14. Milestones and estimates

Estimates assume one experienced iOS developer with graphics experience, working from the web code and docs. Add roughly 30 % if the developer is new to AVFoundation or Metal.

| # | Milestone | Deliverable | Estimate |
|---|---|---|---|
| M0 | Spike | SceneKit shadow-only wall, glass marble, one piece, PRNG port with test vectors, decision SceneKit vs Metal | 1 week |
| M1 | Core port | `MarbleCore` with analysis, planner, timeline; golden-file parity tests green | 2 weeks |
| M2 | Renderer v1 | Full scene on SceneKit: pieces, rails, textures, camera rig, quality tiers; screenshot parity | 3 weeks |
| M3 | Playback + UI | Import, audio engine clock, pause, settings, instrument filter, rotation re-plan | 2 weeks |
| M4 | Export | Offline renderer, AssetWriter, audio mix, test render, Photos save, share, cancel, thermal handling | 2 to 3 weeks |
| M5 | Polish and performance | Accessibility, localisation, haptics, memory/thermal tuning, device matrix testing | 2 weeks |
| M6 | Release | TestFlight, review notes, privacy labels, App Store assets | 1 to 2 weeks |

Total: about 13 to 16 weeks. M1 can start immediately in parallel with the M0 renderer spike if two people are available.

Suggested checkpoints with the maintainer: end of M0 (renderer decision), end of M2 (visual sign-off against the web version), end of M4 (first exported video side by side with a web export).

## 15. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| SceneKit cannot reproduce long soft shadows or the unlit wall with shadow-only overlay | medium | medium | Spike in M0; fall back to a small Metal renderer behind the same protocol |
| SceneKit deprecation pressure | medium | medium | Protocol isolation; avoid SceneKit-only concepts above it |
| FFT differences cause different onsets | high | low | Tolerances, feed web onsets to the planner in tests, document any intentional detector change in both codebases |
| Parity drifts as the web version evolves | high | medium | Golden files regenerated per web release; CI fails when they differ without an update; single source of truth for constants (`CONSTANTS.md`) |
| Export fails or stalls on long songs | medium | high | Chunked writing, disk checks, thermal handling, cancel, soak tests on real devices |
| Thermal throttling during 4K export | high | medium | Adaptive quality, user guidance, optional charging reminder |
| Audio/visual latency mismatch on Bluetooth | medium | medium | Use output latency; add a user-adjustable offset in settings |
| Large imported files exhaust memory | medium | medium | Stream decode; warn above a duration limit; analyse from a memory-mapped file |
| Planner clipping edge cases (known 3 to 5 percent in extreme stress) | medium | low | Implement the swept-sphere repair pass in Swift first if time allows, then back-port to the web |
| App Store review questions about music | low | medium | Clear copy: user-supplied files only, no streaming-service content, no DRM bypass |
| Texture baking pipeline gets stale | low | low | Script the export from the web app, keep it in `Tools/` |

## 16. App Store, privacy and legal

- **Data collection:** none. All processing is on device. State this in the privacy nutrition label ("Data Not Collected"). Do not add analytics SDKs.
- **Permissions and strings:** Photos add-only (`NSPhotoLibraryAddUsageDescription`), optional Media Library if music library import is offered (`NSAppleMusicUsageDescription`), no microphone, no camera.
- **Content rights:** the app processes audio the user provides. The export contains that audio, so make the in-app copy clear that the user is responsible for having rights to share the result. Do not ship copyrighted sample music; use royalty-free or self-made demo audio.
- **Trademarks and characters:** the scene uses generic instruments and a plain marble. Do not add recognisable branded characters or logos.
- **Age rating:** 4+ is likely (no user-generated content hosting, no web access beyond opening links), subject to the questionnaire.
- **Review notes:** include a short demo audio file path or the built-in demo button and instructions for testing export.
- **Export compliance:** no custom cryptography; answer the encryption question accordingly.
- **Licences:** if any third-party component is added later, record its licence in an in-app acknowledgements screen. The current plan has none.

## 17. Stopgap: wrap the web app

If a store presence is needed before the native app exists:

1. A thin SwiftUI app hosting `WKWebView` with the bundled `index.html` (no network needed if both libraries are vendored).
2. Native file picker passes the selected file to JavaScript through a message handler as a blob URL or base64 chunk (avoid base64 for large files; prefer a custom URL scheme handler that streams the file).
3. Disable the web export path when `AudioEncoder` is missing and instead expose a **native export bridge**: JavaScript sends rendered frames... which is expensive at 60 fps. A cheaper compromise is to let JavaScript produce the deterministic plan and have **native code render** with a simplified renderer, which already starts converging on the real native app.
4. Check WebCodecs and AAC support in `WKWebView` on the minimum OS; if absent, hide Render mode and say so.

Treat this as a bridge, not the destination. Time-box it to about two weeks.

## 18. Open questions

1. Minimum iOS version (16, 17 or 18) and iPad support at launch?
2. Is HEVC output wanted at launch, or H.264 only?
3. Should the native app be allowed to diverge visually, or must exports match web exports frame for frame?
4. Should generated plans be cacheable per track (hash of audio plus settings) to open instantly next time?
5. Is a user-adjustable audio/visual sync offset required at launch?
6. Do we want an Apple Watch or Lock Screen widget later? (Out of scope for this plan.)
7. Preferred licence for the shared constants and the planner algorithm so both repositories can reuse them.

## 19. Acceptance checklist

Functional

- [ ] Import an MP3 and a WAV from Files; demo button works.
- [ ] Hits line up with the audio on speakers and on Bluetooth (with offset if needed).
- [ ] Instrument filter replans and restarts.
- [ ] Rotation and iPad split view keep every piece on screen.
- [ ] Pause, resume and interruptions (phone call) behave.
- [ ] 10-second test render completes and saves to Photos.
- [ ] Full render of a 3-minute song at 1080×1920 60 fps with AAC audio; plays correctly in Photos and on a desktop player.
- [ ] 4K render completes on a current device without thermal shutdown.
- [ ] Cancel removes partial files.

Parity

- [ ] Golden-file tests green (PRNG, planner, timeline).
- [ ] Detector within tolerance on all test tracks.
- [ ] Side-by-side screenshots match in layout and colour.

Quality

- [ ] 60 fps live on iPhone 12 in Balanced; no hitches during a 10-minute soak.
- [ ] Memory under budget; no leaks across repeated imports.
- [ ] VoiceOver, Dynamic Type, Reduce Motion and Reduce Flashing honoured.
- [ ] No data leaves the device; privacy label verified.

Release

- [ ] TestFlight build installed on at least four device models.
- [ ] Review notes and demo asset prepared.
- [ ] README, ARCHITECTURE and this plan updated to reflect what shipped.