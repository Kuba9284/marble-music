# Architecture

This document explains how Marble ASMR works from the first byte of audio to the last pixel of a rendered MP4. It is written for someone who has to change the code, port it, or debug it. Function and constant names match `index.html`.

- [1. Design goals and constraints](#1-design-goals-and-constraints)
- [2. The big picture](#2-the-big-picture)
- [3. File anatomy](#3-file-anatomy)
- [4. Units, coordinates and constants](#4-units-coordinates-and-constants)
- [5. Stage 1: audio analysis](#5-stage-1-audio-analysis)
- [6. Stage 2: the planner](#6-stage-2-the-planner)
- [7. Stage 3: the timeline and `frame(T)`](#7-stage-3-the-timeline-and-framet)
- [8. Rendering](#8-rendering)
- [9. Materials and textures](#9-materials-and-textures)
- [10. Camera, sizing and quality](#10-camera-sizing-and-quality)
- [11. Playback and audio sync](#11-playback-and-audio-sync)
- [12. Render mode (MP4 export)](#12-render-mode-mp4-export)
- [13. UI and state](#13-ui-and-state)
- [14. Testing](#14-testing)
- [15. Performance notes](#15-performance-notes)
- [16. Known limitations and ideas](#16-known-limitations-and-ideas)
- [17. Glossary](#17-glossary)
- [18. Graphics pipeline (realism pass)](#18-graphics-pipeline-realism-pass)

---

## 1. Design goals and constraints

**Goals**

1. Take any MP3 or WAV and produce a satisfying, rhythmically exact marble run.
2. Look like the reference ASMR videos: a flat, softly coloured wall, long soft shadows, glossy black/metal/wood instruments, a glass marble, wire rails.
3. Run entirely client-side, hosted as static files (GitHub Pages).
4. Produce a high quality 60 fps video even on devices that cannot render in real time.

**Constraints that shaped the design**

- **One file.** No bundler, no modules. Easy to host and to hand around. This forces compact code and clear section markers (see section 3).
- **Audio is the clock.** Every visual position is a pure function of the song time `T`. Nothing is integrated frame by frame, so the visuals can never drift from the audio and the same function drives live playback and offline rendering.
- **Planning, not simulating.** A live physics engine cannot guarantee that a marble arrives at a specific spot at a specific instant. The app therefore plans the whole run ahead of time using closed-form motion (ballistic arcs and rolling on an incline), choosing geometry that makes each arrival land on a beat.
- **Browser limits.** Autoplay needs a user gesture. `AudioContext.currentTime` is the only trustworthy clock. WebCodecs support varies, especially `AudioEncoder` on Safari.

## 2. The big picture

```
 file / demo buffer
        │  decodeAudioData
        ▼
   AudioBuffer ───────────────┐
        │                     │ (kept for playback and for the render mix)
        ▼                     │
  analyze()  ── onsets[] ─────┤
  {t, type, a}                │
        ▼                     │
   build(onsets)              │
   ├─ ev[]    pieces (hits)   │
   ├─ segs[]  motion timeline │
   └─ rails[] wire rails      │
        ▼                     ▼
   frame(T, dt, live) ◄── T = AudioContext.currentTime - T0     (live)
                      ◄── T = -1.6 + frameIndex / 60            (render)
        ▼
   three.js scene ──► canvas ──► screen   or   VideoFrame ──► VideoEncoder ──► mp4-muxer
```

Three phases, each with a single responsibility:

| Phase | Function(s) | Input | Output | Pure? |
|---|---|---|---|---|
| Analyse | `fft`, `analyze` | `AudioBuffer` | `onsets[]` | yes (given the buffer) |
| Plan | `build`, `motion`, `bounce`, `chk`, `pathBad` | `onsets[]`, `xb`, settings | `ev[]`, `segs[]`, `rails[]`, `dur` | yes, deterministic (`mul(7)` PRNG) |
| Present | `frame`, `cull`, `view`, `tick` | `T` | scene state | yes, a function of `T` plus smoothing state (camera, wall colour, flash) |

The smoothing state in the present phase (camera height `cy`, wall colour, per-piece flash) depends on `dt`. Rendering uses a fixed `dt = 1/60`, so renders are deterministic too.

## 3. File anatomy

`index.html` contains, in order:

1. `<style>`: overlay UI, toast, result dialog, gear button.
2. HTML for the vignette, progress bar, toast, gear button, settings card (`#ui`), result dialog (`#out`).
3. Script tags: three.js r128 (cdnjs) and mp4-muxer 5.2.1 (jsDelivr).
4. One `<script>` with these sections, each introduced by a `/* ---------- ... ---------- */` comment:
   - Helpers and constants (`$`, `mul`, `C`, `R`, `G`, `ZM`, `PADH`, shared `let` state).
   - **audio analysis**: `fft`, `analyze`.
   - **planner**: `PAL`, `REST`, `PW`, `ALP`, `sdBox`, `fl`, `chk`, `pathBad`, `bounce`, `motion`, `build`.
   - **scene**: renderer, lights, wall, textures, marble, piece geometry and materials, `mk`, `mkRail`, `cull`, `resetRun`.
   - **camera + sizing**: `calcCam`, `setShadow`, `resize`, `view`.
   - **per-frame update**: `frame`.
   - **sound + flow**: `click`, `play`, `load`, demo button, pause, gear.
   - **render mode**: `loadScript`, `ensureMuxer`, `wavBlob`, `showOut`, `renderVideo`.
   - The `tick` loop.

The planner section is deliberately **free of DOM and three.js dependencies** except `$('inst').value` and the global `xb`. That is what makes the headless test harness in section 14 possible: the script text up to the `scene` marker can be evaluated in Node with two stubs.

## 4. Units, coordinates and constants

World units are arbitrary but consistent. Roughly, one unit is the width of a small drum.

- The **wall** is the plane `z = 0`. `x` is horizontal, `y` is up (and the run descends toward negative `y`).
- The **marble plane** is `z = ZM = 2.2`. Every piece's centre line and the marble live at this depth. Rods and pegs connect pieces back to the wall.
- `R = 0.42` marble radius.
- `G0 = 18` base gravity (units / s²), lower than a "real" scale so bounces have visible hang time. The working gravity is `G = G0 * (1 + .35 * (SPD - 1))`, where `SPD` is the Marble speed setting (1, 2 or 2.5), set in `build()`.
- `PADH = [.55, .18, .1, .14]` thickness of drum, bar, cymbal, hidden start piece.
- `PW = [1.18, 1.36, 1.43, .93]` widths used by planner collision tests. Geometry is authored larger and scaled by `0.62` in x and z in `mk`.
- `REST = [.5, .62, .55, .5]` restitution per piece type.
- `ALP = [.22, .32, .42, .52]` rail slopes in radians (about 13°, 18°, 24°, 30°).
- `xb` is the half-width of the playable corridor in world units. It is recomputed in `calcCam` from the viewport aspect, clamped to `[3, 5.2]`.

Piece types: `0` drum (low band), `1` wooden bar (mid), `2` cymbal (high), `3` the hidden start piece. The `Instruments` setting can force every visible piece to one type.

Colour handling: three.js r128 does not colour-manage hex values. The helper `C(hex)` converts sRGB to linear (`convertSRGBToLinear`) and the renderer outputs sRGB. Always pass colours through `C`.

## 5. Stage 1: audio analysis

`analyze(buffer)` returns an array of `{t, type, a, s}` sorted by time:

- `t`: onset time in seconds from the start of the song.
- `type`: 0 low, 1 mid, 2 high (which frequency range triggered it).
- `a`: strength normalised to 0..1, used for click loudness.
- `s`: raw detection score used only for selection.

### 5.1 Short-time spectrum

- Mono mix of the first two channels.
- Frame size `N = 1024`, hop `256` (about 5.8 ms at 44.1 kHz), Hann window.
- `fft` is an in-place iterative radix-2 transform on `Float32Array`s.

### 5.2 Bands

Fifteen bands from 40 Hz to 13 kHz with edges (Hz): `40, 80, 120, 170, 250, 350, 500, 700, 1000, 1500, 2200, 3200, 4500, 6500, 9000, 13000`. Edges are converted to bin indices and forced strictly increasing (matters at low sample rates).

Band `k` belongs to a group: `k < 4` low (40 to 250 Hz), `k < 10` mid (250 to 2200 Hz), otherwise high.

Per frame, per band: `cur[k] = log1p(meanMagnitude * 30)`.

### 5.3 Flux with a max-filtered reference

For each band the positive difference against the **maximum of the previous two frames** is accumulated into its group:

```
df = cur[k] - max(prev1[k], prev2[k]);  if (df > 0) flux[group(k)][frame] += df
```

Comparing to a short maximum rather than the previous frame suppresses false onsets from vibrato and slow pitch movement (this is the idea behind SuperFlux).

### 5.4 Detection function

Each group's flux is divided by its own mean so a quiet band can still trigger:

```
s[f] = 0.9 * low[f]/meanLow + 1.0 * mid[f]/meanMid + 0.7 * high[f]/meanHigh
```

### 5.5 Peak picking

- A frame is a candidate when it is the maximum within ±`M` frames (`M ≈ 25 ms`).
- It must exceed `avg * 1.4 + 0.6` where `avg` is the mean of `s` over ±0.4 s (prefix sums make this O(1) per frame).
- Type: for each group take the maximum normalised flux within ±3 frames, weight `[1, .8, .6]`, pick the largest.
- Time: `t = (f * hop + N * 0.4) / sr`. The 0.4 factor is an empirical latency compensation: a spectral flux peak appears when the onset enters the window, not at its centre.
- Strength: `a = min(1, s / (avg * 3 + 1))`.

### 5.6 Selection

Candidates are sorted by `s` descending and greedily accepted if they are at least **0.36 s** from every accepted onset. The result is re-sorted by time. This keeps the strongest hits instead of whichever came first, and the 0.36 s floor is a physics requirement: the planner needs enough time for a hop (section 6).

The analysis yields progress updates every 600 frames (and awaits `setTimeout`) so the UI stays responsive.

## 6. Stage 2: the planner

`build(onsets)` converts onsets into three structures:

- `ev[]`: one entry per piece (plus a hidden start piece at `t = -1.6`): `{t, type, a, x, y, nx, ny, th, vx, vy, w, col, fl, hit}`.
  - `(x, y)`: marble centre at the moment of impact.
  - `(nx, ny)`: unit surface normal at impact (pointing toward the marble).
  - `th`: piece rotation about z, `atan2(-nx, ny)`.
  - `(vx, vy)`: marble velocity just after the bounce; `w`: spin (rad/s).
  - `fl` and `hit` are runtime animation state (flash and last hit time).
- `segs[]`: the **motion timeline**. A list of segments sorted by start time, each valid until the next begins. See 6.1.
- `rails[]`: collision rectangles that double as render descriptions for the wire rails.

`build` is deterministic: a seeded PRNG (`mul(7)`) provides jitter and colour choices.

### 6.1 Segment types

```js
{k:0, t0, t1, x, y, vx, vy, a0, w}          // ballistic flight
{k:1, t0, t1, x, y, tx, ty, v0, a, a0, sg}   // rolling on a rail
```

Evaluation for `tau = T - t0`:

- Flight: `x + vx*tau`, `y + vy*tau - 0.5*G*tau²`, angle `a0 + w*tau`.
- Roll: arc length `s = v0*tau + 0.5*a*tau²`, position `(x + tx*s, y + ty*s)`, angle `a0 - sg*s/R`. `(tx, ty)` is the unit slope direction, `a = 0.714 * G * sin(alpha)` (the 5/7 factor is a solid ball rolling without slipping), `sg` is the direction sign.

The final segment of the track is a flight with `t1 = 1e9` so the marble keeps falling after the last hit.

### 6.2 Collision primitives

`sdBox(p, x, y)` is the signed distance from a point to an oriented rectangle `{cx, cy, th, w, t}`. Every piece and rail is represented as one rectangle (width `w`, thickness `t`), which is enough for the side-on 2D view.

`chk(near, x, y, vx, vy, d)` samples a flight path every ~20 ms and counts samples where the marble centre is closer than `R - 0.06` to any rectangle. `pathBad(m, nl, near)` does the same for a whole planned motion (all flight and roll segments) and additionally tests points along each new rail against existing pieces.

Only the most recent 80 rectangles are tested (`pl.slice(-80)`), because the run only ever descends and old geometry is far above.

### 6.3 The reflection model

`bounce(vx, vy, th, e, w, kick)` reflects the incoming velocity off a surface with angle `th`:

```
n = (-sin th, cos th); flip n if the marble approaches from behind
vn = v·n (negative)
out_normal  = max(-vn * e, kick)           // restitution, with a minimum kick
out_tangent = tangent * 0.92               // friction
spin        = 0.5*w_in - 0.5*(out·t)/R * 0.8
```

The minimum `kick` stands for the springiness of a drum head or wooden bar and guarantees the marble always leaves the surface.

### 6.4 Two kinds of stages

For every piece `i` with gap `Dn` to the next piece, one of two stage types is planned.

**Hop stage (`Dn < 0.8 s`)**

The marble crosses sideways at a steady speed `vx = ±5` and the pieces line up as a descending staircase.

1. Direction `dir` flips when the next piece would leave the corridor (`|x + dir*5*Dn| > xb`). A flip is a "turning piece".
2. Candidate drops: `[0.55, 0.9, 1.4, 2.0]` normally, `[1.7, 2.4, 3.2, 4.2]` on a flip (the turning piece sends the marble well below the row it just crossed so the return row cannot clip the one above).
3. For each candidate: `vy = min((0.5*G*Dn² - drop)/Dn, 0.85*|vin_y|)`. The energy cap means the marble never leaves faster upward than 85% of its incoming downward speed. Non-flip hops also floor `vy` at 0.5.
4. The piece normal is `normalize(vout - vin)` (an exact mirror reflection for whatever restitution results), clamped so `ny >= 0.35` (maximum tilt ≈ 69°).
5. Score by counting violations: piece body versus nearby rectangles, flight path versus nearby rectangles, landing point versus nearby rectangles (`R + 0.35` clearance). Take the first candidate with zero violations, otherwise the one with the fewest.

The hop is a single flight segment of duration `Dn`, so the marble lands on the next piece exactly at its onset time.

**Rail stage (`Dn >= 0.8 s`, and always for the first piece)**

1. `plan(dir)` searches 41 piece angles `th ∈ [-0.9, 0.9]` rad. The score prefers small tilts and a first-flight direction matching `dir`, and adds 30 per collision. The marble leaves with a small kick (1.2).
2. `motion(...)` then builds the segments after the bounce:
   - A short flight (`0.08 s`, or `0.14 s` plus an extra delay) to the rail start.
   - A rail roll on a rail of slope `ALP[ai]`, direction toward more room.
   - If more than 0.9 s remains, a chain: a `0.45 s` drop and another rail in the opposite direction.
   - A final flight to the next piece for whatever time remains.
3. Rail length comes from the time budget: `L = v0*dr + 0.5*a*dr²` where `dr = clamp(rem - 0.12, 0.1, min(1, dm))` and `dm` limits the rail to the available room (`xb - 1.6`).
4. The rail's centre line is 0.37 below the marble centre along the surface normal (the marble straddles two rods 0.44 apart and sits on both). Overhang is 0.3 behind the start and 0.12 beyond the end so the marble leaves cleanly.
5. At the rail end the marble gets a small lift (`0.9 * normal`) so it clears the rod end.
6. The planner tries four extra start delays (`0, .12, .25, .4`) times four slopes and takes the first path with zero `pathBad` violations and a drop of at least 0.55.
7. If the resulting end position is outside the corridor, the stage is re-planned with the direction flipped.

After a rail stage the direction is taken from the sign of the exit velocity so the next hop continues the same way.

### 6.5 Why the staircase and flip rules exist

Early versions let the marble zig-zag back and forth on nearly the same row; the return trip passed straight through earlier pieces. The fixes that mattered most:

- Pieces were scaled down so fast hops have room.
- Minimum drop per hop plus the larger drop on a turning piece.
- Candidate search with collision counting instead of picking the first plausible angle.
- Thinning onsets to at least 0.36 s so hops are physically possible at `G = 18`.
- Limiting hits to the top face (the normal must keep `ny >= 0.35` and arrival must be from above).

## 7. Stage 3: the timeline and `frame(T)`

`frame(T, dt, live)` is the only place scene state changes during playback or render:

1. **Hits.** Advance `idx` past every `ev` whose time is `<= T`. For each: `fl = 1`, `hit = t`, and in live mode play a click.
2. **Marble.** Advance the segment pointer `sg` to the segment containing `T`, evaluate position and angle (section 6.1), set `marble.position` and `marble.rotation.z`.
3. **Camera.** Smooth `cy` (section 10).
4. **Culling.** `cull(y)` creates and removes piece and rail meshes by vertical window.
5. **Wall colour.** Every 9 seconds the target colour advances through five muted colours; the current colour eases toward it at rate `1.4/s`.
6. **Piece animation.** Flash decays at `3.2/s`; emissive intensity is `fl² * 2.6`. A struck piece dips along its normal by `-0.2 * sin(pi*u/0.5) * (1 - 0.3*u/0.5)` for `u < 0.5 s` after the hit, then returns.
7. `view()` copies the colour to the wall and clear colour, positions wall, shadow catcher, camera and sun.

Because `T` can only increase, the pointers `idx` and `sg` only advance. `resetRun()` rewinds them and clears meshes.

## 8. Rendering

### 8.1 Scene graph

- Wall: `PlaneGeometry(140, 320)` with `MeshBasicMaterial({color, toneMapped:false})`. No lighting, so no gradients or grain.
- Shadow catcher: a second plane 0.01 in front with `ShadowMaterial({opacity:.4, color:0x14102a})`. It only receives shadows.
- Pieces: one `Group` per piece (rod + peg + mesh) created lazily by `mk(i)` from `ev[i]`.
- Rails: one `Group` per rail created by `mkRail`.
- Marble: a `Group` with the core, the glass body, the reflection shell and a few bubbles.
- Lights: one hemisphere light, one directional light that casts VSM shadows.
- Environment: a small canvas-painted gradient with two bright rectangles, converted with `PMREMGenerator.fromEquirectangular`, used for reflections on metal, wood and glass.

### 8.2 Lighting and shadows

- Sun at `(13, cy+10, 11)` relative to the camera follow height, so shadows fall to the left across the wall like the reference.
- `VSMShadowMap`, `radius = 8`, `blurSamples = 25` for long soft penumbrae. Map size 4096 (Ultra) or 2048 (Balanced); 4096 forced in render mode.
- Shadow frustum is `±28` in both axes with `far = 90`.
- Tone mapping is ACES filmic, exposure 1.05; the wall opts out so its colours are exact.

### 8.3 Culling

`cull(y)` keeps every piece whose `ev[i].y` is between `y - 34` and `y + 34` and every rail with `cy` in `(y - 36, y + 36)`. Using the vertical window (rather than "N pieces behind the marble") is what stops pieces vanishing while still on screen.

### 8.4 The marble

- **Glass body**: `MeshStandardMaterial` tinted `0xcfe6ff`, `transparent`, `opacity 0.26`, `depthWrite:false`, `renderOrder 1`.
- **Reflection shell**: same geometry, metallic white, `AdditiveBlending`, `opacity 0.4`, `renderOrder 2`. Adding reflections on top keeps highlights bright; a plain low-opacity material would fade them.
- **Core**: sphere at `0.76R` with a ribbon texture as both `map` and a separate `alphaMap`, `alphaTest 0.5`, double sided. Using alpha test (not blending) keeps it in the opaque pass so the glass renders correctly over it.
- **Bubbles**: seven tiny spheres inside.

Transmission (`MeshPhysicalMaterial.transmission`) was tried and removed: it rendered as an opaque milky sphere on some mobile GPUs and costs a full extra render pass.

## 9. Materials and textures

All textures are generated at start-up by `cvs(w, h, draw)` which draws to a canvas at 2x resolution (the 2D context is scaled by 2), sets sRGB encoding, repeat wrapping and 16x anisotropy.

| Texture | Use | Technique |
|---|---|---|
| `wood` | bar top and sides | dark base, 900 wavy grain lines of varying alpha, 1400 pores, three ring-shaped knots; also the bump map |
| `metalT` | drum shell | 9000 horizontal brushed hairlines plus scratches; also the bump map |
| `darkT` | rods, pegs, rails | vertical brushed lines and speckles; also the bump map |
| `lathe` | cymbal faces | concentric rings of random alpha from the centre, dark hub; also the bump map |
| `headT` | drum heads | cream base, speckle noise, 4 px weave grid, dark rim ring, soft radial shading; also the bump map |
| `swirl` / `swirlA` | marble core | seven tapered ribbons and fourteen dots; colour image plus a white-on-black alpha image drawn from the same seeded generator `rib` |

Piece materials are created per piece (`mats(e)`) because each has its own emissive colour. They are disposed in `cull`. Shared textures and geometries are never disposed.

Extra detail meshes: chrome hoop rings on drums (`hoopR`) and a bronze bell dome on cymbals (`bellG`) are children of the piece mesh so they inherit its tilt and scale.

## 10. Camera, sizing and quality

`calcCam()`:

```
k  = tan(24°)                          // half of the 48° vertical FOV
D  = clamp(ZM + 6.4 / (k * aspect), 18, 34)   // camera distance
xb = clamp((D - ZM) * k * aspect - 1.4, 3, 5.2)
```

On a tall phone (`aspect ≈ 0.46`) the camera pulls back to about 33 units so a 12.8-unit-wide corridor fits; on landscape `D` stays 18 and `xb` is capped at 5.2 so the run stays compact.

The camera sits at `(1.2, cy + 3.6, D)` and looks at `(0.3, cy - 1.6, 0)`. The follow target is the marble `y - 2`; the camera ignores movement within a **dead zone of ±2.2** and, outside it, chases at rate `2.2 + 1.5 * |excess|` per second. That is gentle while the marble is near the middle and catches up faster as it nears the edge.

`resize()` sets pixel ratio (Ultra: up to 2, Balanced: up to 1.25), canvas size, aspect, recomputes `D`/`xb`, and sets the shadow map size. The graphics default is Balanced on coarse-pointer devices (phones) and Ultra elsewhere.

## 11. Playback and audio sync

- `play()` resets the run, builds the plan, starts an `AudioBufferSourceNode` at `T0 = ctx.currentTime + 1.6`.
- The visual clock is `T = ctx.currentTime - T0`. It starts at -1.6 so the marble falls from the hidden start piece during the lead-in, then the first hit lines up with the first onset.
- Pause is `ctx.suspend()`; because `currentTime` freezes, the marble and shadows freeze with it.
- Clicks are tiny oscillator blips (170 / 640 / 1900 Hz by type, 140 ms decay) created at hit time. The checkbox can disable them.
- When the buffer ends, `onended` shows the settings card again after 2.5 s.

Visual latency (display and Bluetooth output) is not compensated.

## 12. Render mode (MP4 export)

`renderVideo()` produces an MP4 without needing real-time performance.

1. **Feature checks.** Requires `VideoEncoder`; loads `mp4-muxer` through `ensureMuxer()` (script tag first, then jsDelivr and unpkg fallbacks). Checks `VideoEncoder.isConfigSupported` for the chosen size. Checks `AudioEncoder` support for AAC separately.
2. **Setup.** Pixel ratio 1, canvas resized to the chosen resolution (1080×1920, 1920×1080, 2160×3840, 3840×2160), `calcCam()` recomputes corridor width for that aspect, shadow map 4096, and `build()` is re-run so the plan fits the new aspect.
3. **Frames.** For `f = 0 .. total-1`: `frame(-1.6 + f/60, 1/60, false)`, `renderer.render`, `new VideoFrame(canvas, {timestamp})`, `encode` (keyframe every 120 frames), close the frame, and apply back-pressure (`encodeQueueSize > 6`). Every 10 frames the loop yields to the browser to repaint progress.
4. **Codec.** `avc1.640032` (High profile, level 5.0) for 1080p-class sizes, `avc1.640034` (level 5.2) for 4K-class; bitrate `width * height * 60 * 0.3` (about 37 Mbit/s at 1080p60).
5. **Audio.** The decoded buffer is copied, the click blips are mixed in at each hit time, and 4096-sample planar float `AudioData` chunks are fed to an AAC `AudioEncoder` (256 kbit/s) with timestamps offset by the 1.6 s lead-in.
6. **Mux.** `mp4-muxer` with `fastStart: 'in-memory'` assembles the file in an `ArrayBuffer`.
7. **Test mode.** The "first 10 seconds" option renders 600 frames and only the first 8.4 s of audio (10 s minus the lead-in).
8. **Output.** `showOut()` displays a dialog with a `<video>` preview, **Download MP4**, **Share / save to Photos** (Web Share API with a `File`, falling back to a download link) and, only when AAC is unavailable, **Download audio (WAV)**. All saving is triggered by a button press, which keeps iOS and strict browsers happy (they block programmatic downloads that happen long after the original tap).
9. **Errors.** The whole export is wrapped in `try/catch`; any failure restores the live view and shows a message instead of hanging.

If AAC encoding is unavailable the MP4 is video-only and the mixed audio is offered as a 16-bit stereo PCM WAV (`wavBlob`).

Memory: the muxer keeps the whole file in RAM. A 3-minute 1080p60 render at ~37 Mbit/s is roughly 800 MB; 4K is several times that. Use the 10-second test mode and lower resolutions on phones.

## 13. UI and state

Global mutable state (all `let` at the top of the script):

| Name | Meaning |
|---|---|
| `AC` | `AudioContext` |
| `ev`, `segs`, `rails` | the plan |
| `idx`, `sg` | pointers into `ev` and `segs` |
| `T0` | `ctx.currentTime` corresponding to song time 0 |
| `started`, `paused`, `rendering`, `pendingRender` | flow flags |
| `lastB`, `lastN` | last decoded buffer and its onsets (used to re-plan on setting changes and to render) |
| `cy` | camera follow height |
| `D`, `xb` | camera distance and corridor half-width |
| `dur` | song time of the last hit |

The settings card (`#ui`) doubles as the start screen and the pause menu:

- Choose audio file, Try a demo melody.
- Instruments: all, drums only, wooden bars only, cymbals only (changing it replans and restarts).
- Graphics: Ultra or Balanced.
- Soft marble clicks.
- Render mode: resolution, test-render checkbox, Render button.
- Resume (only while a track is loaded).

The gear button suspends audio and shows the card. Tapping the canvas toggles pause.

Pressing Render with no song loaded sets `pendingRender` and opens the file picker; `play()` checks the flag and calls `renderVideo()` instead of starting playback.

## 14. Testing

There is no test runner; two layers of checks have proved useful.

### 14.1 Syntax check

```bash
node -e "const s=require('fs').readFileSync('index.html','utf8');
const m=s.match(/<script>([\s\S]*)<\/script>/);new Function(m[1]);console.log('ok')"
```

### 14.2 Headless planner and detector harness

Evaluate everything before the `scene` marker in a Node `vm` context with stubs:

```js
const fs=require('fs'),vm=require('vm');
const js=fs.readFileSync('index.html','utf8').match(/<script>([\s\S]*)<\/script>/)[1];
const pre=js.slice(0,js.indexOf('/* ---------- scene ---------- */'));
const ctx={document:{getElementById:()=>({value:'all',checked:true,textContent:'',style:{}})},
  THREE:{Color:class{constructor(h){this.h=h}convertSRGBToLinear(){return this}}},setTimeout,console,Math};
vm.createContext(ctx);vm.runInContext(pre,ctx);
// buf = {sampleRate, numberOfChannels, length, getChannelData:()=>Float32Array}
vm.runInContext('(async()=>{xb=5;const on=await analyze(buf);build(on);/* assertions */})()',ctx);
```

Useful assertions (all used during development):

- **Detection**: count of onsets, minimum gap is at least 0.36 s, type distribution is not degenerate.
- **No piece overlap**: for every pair of pieces within 3 units, sample five points along one against `sdBox` of the other; expect zero hits.
- **No marble phasing**: step `T` every 4 ms, evaluate the marble from `segs`, and for every piece and rail (skipping the piece being struck within ±0.06 s) require `sdBox >= 0.22` (resting on a rail naturally sits at about 0.30).
- **Corridor**: min/max of `ev[i].x` stays inside `±xb` (plus the allowed overshoot of about 1).
- **Stress**: random onset sequences with gaps drawn from `[.36 .4 .45 .5 .6 .75 1.1 1.8]` for 60 s, several seeds. The demo melody currently has 0 penetrating samples; the random stress runs still show about 3 to 5 percent, mostly the marble leaving a rail end.

### 14.3 Manual browser checklist

- Demo melody plays, pieces appear before the marble reaches them and disappear only after scrolling out of view.
- Pause and resume keep audio and visuals together.
- Each instrument filter works and replans.
- Portrait and landscape both keep every piece on screen.
- 10-second test render completes and the dialog offers a download; open the MP4 in a desktop player and confirm audio and video line up at the first hit.
- Render in Chrome and in iOS Safari; confirm the WAV fallback when AAC is missing.

## 15. Performance notes

- **Planner cost.** Hop stages evaluate at most four candidates; rail stages evaluate 41 angles, then up to 16 motion variants with path sampling, each against at most 80 rectangles. A 4-minute song plans in well under a second on a laptop.
- **Analysis cost.** About 41,000 FFTs of size 1024 for a 4-minute song at hop 256. A few seconds on a phone; progress is shown.
- **Draw cost.** Only pieces within ±34 units vertically are alive, usually 20 to 60 meshes plus rails. Shadows are the dominant cost; Balanced mode halves the shadow map and caps pixel ratio at 1.25.
- **Allocation.** Per-frame work allocates almost nothing except the camera/lerp temporaries; piece materials are created and disposed as pieces enter and leave the window.

## 16. Known limitations and ideas

- Irregular rhythms with many long gaps still produce rare clipping at rail ends. A second pass that nudges the rail's start delay or slope until a swept-sphere test is perfectly clean would remove it.
- Strongest-hit selection ignores tempo. A beat tracker could snap hits to a grid, making the layout even more regular.
- Detection is mono. Stereo difference information or separate vocal/drum stems would give richer type assignment.
- Real refraction for the marble would need `transmission` or a custom shader; both have mobile cost.
- Move to modules and vendored dependencies if the file grows past what is comfortable in one HTML document.
- `mp4-muxer` is deprecated by its author in favour of Mediabunny. It still works; migrating is a contained change inside `ensureMuxer` and `renderVideo`.

## 17. Glossary

- **Onset**: the moment a note or percussive hit begins.
- **Spectral flux**: how much the spectrum increased from one frame to the next; large at onsets.
- **Hop (analysis)**: the number of samples between consecutive analysis frames. Not to be confused with a **hop stage** in the planner.
- **Hop stage / rail stage**: the two kinds of motion planned between consecutive pieces.
- **Turning piece**: a piece where the marble reverses horizontal direction at the edge of the corridor.
- **Corridor**: the horizontal band `[-xb, xb]` where the marble and pieces live.
- **Segment**: one entry of `segs`, a closed-form piece of the marble's motion.
- **SDF / `sdBox`**: signed distance function to an oriented rectangle.
- **VSM**: variance shadow maps, giving soft shadows from a single filtered map.
## 18. Graphics pipeline (realism pass)

What changed in the scene section, and why. Everything here is a pure function of `T` (plus `dt` smoothing), so live view and MP4 export still match.

- **Quality tiers (`QT`).** `u` (desktop) and `b` (phones, chosen by `pointer:coarse`). Both cap the pixel ratio at 2; an iPhone 13 reports 3, which would cost 2.25x the pixels for no visible gain. `b` uses one shadow light, a 2048 map, `MeshStandardMaterial` instead of `MeshPhysicalMaterial`, lower-poly geometry and half-size procedural textures. Render mode always uses the `u` look at the chosen output size. 4K options are removed on phones.
- **Studio environment.** The reflection environment is now a dim gradient room with HDR softbox rectangles, prefiltered with `PMREMGenerator.fromScene`. Realistic metal and glass are recognised by the shape of the lights in their highlights, so this matters more than any texture. Keep softbox intensities modest: the first version was too bright and washed the glass and lacquer to white.
- **Glass marble.** Three transparent shells (back faces, front faces, additive shine) plus the opaque ribbon core. `glassFx` patches the standard shader: alpha grows towards the rim (Fresnel) and a cosine palette over the view angle tints the glass, shifting with `PH` (driven by song time). The marble itself does not cast into the shadow maps.
- **Wall shadow of the marble.** `msh` (dark ring) and `cau` (coloured additive focus) are placed where the sun ray through the marble meets the wall (`SO`, `SA`, `SK`). This is how real glass shadows look, and it keeps the wall mesh flat.
- **Contact shadows.** On desktop a second, tighter shadow light (`sun2`, intensity 0, shadow only) multiplies with the wide soft one, so the shadow is dark near the object and soft further away.
- **Materials.** Roughness maps break up the highlights (streaks, wear). Wood bars are beveled extrusions with planar UVs. Chrome and clearcoat use the environment. The hit flash also drives an additive glow sprite per piece (cheap bloom).
- **Bounce light.** `hemi.groundColor` follows the wall colour, so the undersides of pieces pick up the wall tint.
- **Finish pass.** `draw(T)` renders the scene, then a full-screen vignette and film grain (grain seed from `T`, so it is deterministic) in the same canvas. This replaces the old CSS vignette so exported videos get it too.
- **Phone performance.** `warm()` builds one piece of each type and a rail and renders once at start-up so shader compilation does not stall the first hits. The tick loop lowers the pixel ratio in 0.25 steps when frames stay above 24 ms and never raises it again. `cull` now disposes every per-piece material and glow sprite (`drop`).
- **Verification.** Screenshots were taken in headless Chrome with software WebGL at 390x844 (iPhone 13 CSS size, pixel ratio 3, capped to 2). That checks the look and shader compilation, not real GPU frame rate or MP4 encoding; test those on a device.

### 18.1 Marble speed (`SPD`) and steep rails

`build()` sets `G = G0 * (1 + .35 * (SPD - 1))` (gravity grows more slowly than the drops, so the marble picks up speed gently instead of streaking) and multiplies every hop drop candidate and the hop's minimum upward speed by `SPD`. Vertical distances scale by `SPD` while every flight keeps its duration, so landings stay exactly on the beats. Options: 1, 2, 3 (default) and 4.

Rails are steep drops: `ALP = [.8, 1, 1.2, 1.4]` rad (46 to 80 degrees), and rail acceleration follows the scaled gravity. Fast steep rails launch the marble sideways, so `motion()` limits them: the speed the marble carries onto a rail is capped at `6/cos(slope)`, a rail is at most 9 units long, and `dr` is shortened (up to 9 times, by 0.8) until the predicted landing x (rail end plus the flight that follows at the exit speed) is inside the corridor. The search in `plan` adds 200 to the cost of any variant that still ends outside the corridor, and if the best plan has any cost the other direction is tried and the cheaper one kept. `pathBad` also checks the new rails against this motion's flights and the previous three segments, because a steep rail's back overhang can sit in the arc the marble just flew.

Less regular layout: each hop picks its sideways speed in `[4, 6.4]`, every clear drop depth is a candidate and one is chosen at random (seeded `rng`, so the plan stays deterministic), about a third of the medium gaps (0.62 to 0.8 s) get a rail, and the rail search starts at a random slope.

Measured on the 34 s demo (portrait iPhone 13 view, headless Chrome): total fall 129 / 408 / 552 units and peak speed 17 / 78 / 101 units/s at 1x / 3x / 4x, marble always on screen. Planner harness at xb=5: demo penetration 0 to 0.33 percent at 1x to 4x, stress 0.2 to 1.9 percent, no piece beyond x=5.3.


### 18.2 Short drops and glow detail

From `SPD >= 2` every gap of at least 0.5 s gets a rail (`rt` in `build()`; at 1x the drops are small and rails would crowd). Free falls between rails are 0.1 to 0.28 s (`fd`, searched with the other rail parameters), so no free fall lasts much more than 0.5 s. The harness reports `maxFreeFall`, `peakSpeed` and `deep` (marble centre inside a piece or rail); grazes (`penetration`, within 0.22 of a piece) are allowed up to 12%.

Glow detail: rails use the shared `neon`/`neonDot` materials, whose emissive hue follows the song and pulses on hits (shared, so never disposed). Each piece has its own emissive peg (`pm`, disposed through `x`), and the piece emissive has a small always-on floor that rises with the marble's proximity and the hit flash.
