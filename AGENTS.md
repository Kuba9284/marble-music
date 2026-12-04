# AGENTS.md

Instructions for AI coding agents (and humans in a hurry) working on Marble ASMR. Read this fully before editing `index.html`. For how the system works, read [ARCHITECTURE.md](ARCHITECTURE.md); this file is about **how to change it safely**.

## 1. What this project is, in five lines

- A single static file, `index.html`, that turns an uploaded MP3/WAV into an ASMR-style marble run: detect beats, plan a collision-free path, draw it with three.js, optionally export a 60 fps MP4.
- Hosted on GitHub Pages. No build step, no backend, no tracking, no uploads.
- Everything visual is a **pure function of song time `T`**; audio is the clock.
- The planner (`build`) is deterministic and testable in Node without a browser.
- Dependencies: three.js r128 (cdnjs) and mp4-muxer 5.2.1 (jsDelivr, unpkg fallback).

## 2. Ground rules (read these twice)

1. **Keep it one file.** Do not introduce a bundler, framework, TypeScript, modules, or extra files unless the maintainer asks. Vendoring a library next to `index.html` is acceptable only if requested.
2. **Pin every CDN URL to an exact version.** Never use `latest`, ranges or bare package names. Prefer versions that have been published for at least two weeks.
3. **Never use `localStorage`/`sessionStorage` to store song data**, and never upload user audio anywhere. All processing is local. (Small view preferences are acceptable if ever needed, wrapped in `try/catch`.)
4. **Do not break determinism.** `build()` must produce the same plan for the same onsets, `xb` and settings. Use the seeded PRNG `mul(seed)`; never call `Math.random()` inside planning or in anything `frame()` depends on. (`Math.random()` is acceptable only for the click pitch jitter and the demo noise.)
5. **`frame(T, dt, live)` must stay a pure function of `T` (plus smoothing state advanced by `dt`).** No `performance.now()`, no wall-clock reads, no reading `AudioContext` inside it. The caller supplies `T`. Rendering at fixed `dt = 1/60` must give the same picture every time.
6. **Colours go through `C(hex)`** (sRGB to linear). Forgetting this makes everything washed out.
7. **The wall stays flat.** No texture, no bump map, no lit material on the wall. The wall is `MeshBasicMaterial` plus a `ShadowMaterial` overlay. The marble's contact ring and caustic are two small separate sprites in front of the wall (`msh`, `cau`); they do not touch the wall mesh. Set `CAUSTIC=false` to remove them. The maintainer asked for this three times; do not reintroduce grain, plaster, noise, gradients or vignette-like lighting on the wall mesh.
8. **The marble only lands on the top face of a piece** (normal `ny >= 0.35` and arrival from above). Never allow underside or back hits.
9. **Do not add downloads that happen automatically after a long async task.** Browsers (especially iOS Safari) block them. Use the result dialog with button-driven save/share (`showOut`).
10. **Do not claim something works in a browser unless you ran it in one.** Headless Node checks cover detection and planning only; say so in your summary.

## 3. Repository map

```
index.html         the whole app
tests/harness.js   headless planner and detector checks (Node, no dependencies)
README.md          user-facing overview and deployment
ARCHITECTURE.md    deep dive (pipeline, data structures, physics, render mode, tests)
AGENTS.md          this file
iOS-port-plan.md   native iOS plan
```

Inside `index.html` the script is divided by comments of the form `/* ---------- name ---------- */`. The test harness slices the script at the `/* ---------- scene ---------- */` marker, so **keep that marker exactly as written, keep everything before it free of DOM/three.js use (apart from `$('inst').value`, `C`, and the globals), and keep everything the planner needs defined before it.**

## 4. Quick commands

```bash
# serve locally (needed for the muxer script and file pickers)
python3 -m http.server 8000

# syntax-check the script block
node -e "const s=require('fs').readFileSync('index.html','utf8');const m=s.match(/<script>([\s\S]*)<\/script>/);new Function(m[1]);console.log('ok')"

# headless planner/detector tests (demo melody x3 seeds, six random stress seeds; exits 1 on failure)
node tests/harness.js
```

There is no lint config. Follow the style notes in section 7.

## 5. Mental model of the code

- `analyze(buffer)` returns onsets `{t, type, a, s}`. `type` is 0 low, 1 mid, 2 high.
- `build(onsets)` fills three globals: `ev` (pieces), `segs` (the marble's closed-form motion timeline), `rails` (wire rails). It reads the global `xb` (corridor half-width) and `$('inst').value`.
- `segs` entries are either flights `{k:0,...}` or rail rolls `{k:1,...}`. Everything the marble does is described by these two forms. If you add a new kind of motion, add a new `k` and extend the evaluator in `frame()` and the sampler in `pathBad()` and in the test harness.
- `frame()` advances pointers, positions the marble, runs the camera, culls/creates meshes and animates pieces. It does **not** render; `tick()` or `renderVideo()` call `renderer.render`.
- `cull()` creates meshes lazily from `ev`/`rails` by vertical window; do not create all meshes up front.
- The settings card is also the pause menu.

## 6. Invariants the planner relies on

If you change a number, re-run the harness and check these still hold.

| Invariant | Why |
|---|---|
| Onsets are at least 0.36 s apart | A hop at `G = 18` needs that much time to drop at least half a marble |
| Every hit time equals the start time of a segment | Landing accuracy: the marble's arrival and the piece's `t` must be the same number |
| Hop `vx = ±5`, minimum drop 0.55 (1.7 on a turn), both multiplied by `SPD` | Prevents the return row clipping the row above |
| `G = G0 * (1 + .35 * (SPD - 1))`; from `SPD >= 2` every gap of 0.5 s or more gets a rail and falls between rails are at most about 0.3 s; rail slopes `ALP` are 46 to 80 degrees; rail length is at most 9; rail entry speed is capped at `6/cos(slope)`; each rail is shortened until its predicted exit stays in the corridor; a plan that lands outside the corridor costs 200 | Gravity and drops scale together so arcs keep their timing. Fast steep rails otherwise launch the marble far off screen (stress seeds reached x=37 before these limits) |
| New rails must not cross this motion's flights or the previous three segments | A steep rail's back overhang can sit in the arc the marble just flew; the planner checks this in `pathBad` |
| Piece normal `ny >= 0.35` | Limits tilt to about 69° and guarantees top-face hits |
| Rail centre line is 0.37 below the marble centre | The marble straddles two rods at `z = ZM ± 0.22`; changing rod spacing requires changing this |
| Rail overhang 0.3 behind, 0.12 ahead | A long front overhang makes the marble clip when it leaves the rail |
| `PW`, `PADH` and mesh scale (`0.62`) agree | Collision rectangles must match what is drawn |
| `xb` in the planner equals the one used when the plan was built | Rebuild (`build`) whenever aspect or resolution changes (render mode does this) |
| `segs` sorted by `t0`; the last flight has `t1 = 1e9` | `frame()` advances a pointer and never searches backwards |

## 7. Code style

The file is intentionally dense. Match it:

- Two-space indentation inside functions, one statement per line for anything non-trivial, but short guards and loops may be one-liners.
- `const` by default, `let` for state. No classes. No external helpers.
- Short names for hot variables (`e` event, `s` state, `c` current vector, `q` rectangle) are fine; give any new top-level name a descriptive meaning and a one-line comment if it is not obvious.
- Section comments `/* ---------- name ---------- */` separate regions. Add comments for **why**, not what.
- Typographic punctuation in user-visible strings: use `’` and `“ ”` rather than straight quotes, and `…` for ellipses, consistent with existing strings.
- Keep UI strings short and plain. Say what happened and what to do.
- Do not add dependencies for something achievable in ten lines.

## 8. Recipes

### 8.1 Change how many hits you get

Edit the gap in the greedy selector at the end of `analyze` (`0.36`). If you lower it, you must also lower `Dn` thresholds in the hop stage and re-check the minimum drop (`0.5*G*Dn*Dn - dp` must stay positive for the smallest candidate, or the hop will launch downward). Re-run the stress harness.

### 8.2 Make detection more or less sensitive

In `analyze`: the threshold `avg * 1.4 + 0.6`, the window `W` (0.4 s), and the weights `.9 / 1 / .7`. Higher multipliers reduce false positives; lower `W` makes it adapt faster to dynamics. Always run the harness against the demo melody and one real song and compare the count and type distribution.

### 8.3 Add a new instrument type

1. Pick a type number (`4`). Extend `PADH`, `PW`, `REST` arrays and the click frequency array in `click()` and in `renderVideo` (the render mix).
2. Add geometry to `geo[]` and a case in `mats(e)`. Remember `gl` (which materials get the emissive flash).
3. Decide how it is chosen: extend the band-to-type mapping in `analyze` or add an option in the Instruments `<select>` (the value is the type number; `'all'` leaves types unchanged).
4. Keep the visible footprint consistent with `PW` and `PADH` and the `0.62` scale in `mk`.
5. Add detail extras (like drum hoops) as children of the piece mesh so they inherit tilt.
6. Update ARCHITECTURE.md section 9.

### 8.4 Change gravity or marble size

`G` and `R` are used by the planner and by `frame()`. For a faster or slower fall use the `SPD` multiplier (the Marble speed setting) rather than editing `G0`; it scales gravity and drops together and is tested at 1, 2, 3 and 4 (`node tests/harness.js index.html 5 3`). Changing either changes feasible hop heights, rail lengths and marble contact offsets (`0.37` is derived from `R` and the rod spacing). Treat as a physics change: rerun the harness, expect to retune drops and candidate lists, and recheck the camera (`D`, `xb`).

### 8.5 Change the look of the glass

Edit the marble block in the scene section. Keep the core in the **opaque pass** (alpha test, not blending) and the glass and shell as transparent layers with `renderOrder`. Avoid `transmission` unless you verify it on a real phone.

### 8.6 Add a new texture

Use `cvs(w, h, draw)`. Draw with the seeded `rr()` generator for repeatability. Pass the texture as both `map` and `bumpMap` where relief helps. If it will be used on a cylinder's side, remember the UV orientation: `u` runs around, `v` runs along the height.

### 8.7 Change export resolution or codec

Resolution options live in the `#res` `<select>` as `WIDTHxHEIGHT` strings. The codec string is chosen in `renderVideo` (`avc1.640032` for up to roughly 1080p, `avc1.640034` above 2.2 megapixels). Check `VideoEncoder.isConfigSupported` before starting. Do not remove the audio fallback (`aOK`) path.

### 8.8 Replace `mp4-muxer`

It is deprecated upstream (Mediabunny is the successor). Swap inside `ensureMuxer` and the muxer construction, `addVideoChunk`, `addAudioChunk`, `finalize` calls in `renderVideo`. Keep the same public behaviour: fast start, in-memory target, video-only fallback.

### 8.9 Make the page work offline

Download three.js r128 and mp4-muxer 5.2.1 next to `index.html`, change the two `<script src>` tags and the two URLs in `ensureMuxer`. Document the new files in the README and the repository map above.

## 9. Testing requirements for any change

Minimum before you say "done":

1. **Syntax check** (section 4) passes.
2. **Harness** from ARCHITECTURE.md section 14 passes for:
   - the demo melody: at most 0.5 percent penetrating samples (the harness enforces this; it is 0 to 0.33 percent at 1x to 4x), zero piece overlaps, corridor respected;
   - at least six random stress seeds: no crashes, penetration not worse than the current baseline (about 0.2 to 2 percent for the irregular stress sets), no piece outside the corridor.
3. If you touched `analyze`: compare the number of onsets and the minimum gap on the demo melody before and after.
4. If you touched rendering: describe what you could not verify without a browser (you usually cannot).
5. If you touched render mode: list which browsers you tested. If none, say "untested in a browser".

Add or update harness assertions when you add behaviour. A bug fix without a failing-then-passing check is incomplete if it concerns planning or detection.

## 10. Known pitfalls (learned the hard way)

- **Underestimating gravity scale.** At `G = 24` and a 0.7 drop target the marble felt far too fast; `G = 18` with 0.55 drops felt right. Perceived speed is dominated by vertical drop per hit.
- **Random zig-zag layouts overlap.** Any scheme that lets the marble return along the same row will clip unless it deliberately drops below it.
- **Rails everywhere look wrong.** Rails belong to long gaps. Short gaps use hops.
- **Wall texture complaints** can also come from lighting gradients and shadow noise, not just bump maps. That is why the wall is unlit.
- **`transmission` glass** looked solid on a phone. Use the alpha-blended body plus additive reflection shell.
- **Pieces disappearing early** came from culling by index. Cull by vertical window.
- **Downloads silently failing.** Causes seen or likely: an unverified muxer version (now 5.2.1), `AudioEncoder` missing in older Safari (now detected, with a WAV fallback), and programmatic clicks after long async work (now a dialog with user-initiated buttons). Always surface errors to the user.
- **Autoplay.** `AudioContext` must be created or resumed inside a user gesture. `load()` and the demo button do this.
- **iOS Safari quirks:** the Web Share API with files works only on a user gesture and on recent versions; `<video>` needs `playsinline`.
- **VSM shadow artefacts.** Do not set both a very large blur radius and a tiny shadow map. Light bleeding appears if casters overlap receivers at similar depth. The wall is only a receiver and the shadow catcher sits 0.01 in front of it.
- **Resizing in render mode** must not run the normal `resize()` (it is guarded by `rendering`); `renderVideo` sets the size itself and calls `resize()` at the end.
- **Memory.** The muxer buffers the whole MP4. Warn before suggesting 4K for long songs.

## 11. Pull request / commit checklist

- [ ] Single-file rule respected, no new dependencies, CDN versions pinned.
- [ ] No `Math.random()` in planning or frame logic.
- [ ] Colours via `C()`.
- [ ] Wall untouched (flat colour plus shadow catcher).
- [ ] Syntax check and harness results pasted into the PR description.
- [ ] README feature list and limitation table updated if user-visible behaviour changed.
- [ ] ARCHITECTURE.md updated if you changed a constant, data structure or stage.
- [ ] No console errors on load (open the page and look).
- [ ] If you changed the planner: stress results before and after.

Commit message style: a short imperative summary (`Fix rail end clipping`), then a paragraph explaining the cause and the measurement that proves the fix.

## 12. How to report back (for agents)

End your work with:

1. What you changed, in plain language, grouped by user-visible effect.
2. What you ran (commands and their outputs, summarised) and what you could **not** run.
3. Any behaviour changes that affect the plan (number of hits, speed, layout).
4. Follow-ups you recommend, flagged as optional.

Do not pad with marketing language or restate the code. If something regressed, say so first.

## 13. Out of scope unless asked

- Accounts, cloud storage, sharing links, analytics.
- Server-side rendering.
- Copying existing videos, characters or trademarks into the scene.
- Swapping three.js for another engine.
- Bundling the iOS app into this repository (see `iOS-port-plan.md` for the separate plan).