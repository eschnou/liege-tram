# Liège Tram Simulator — 90-second teaser

Final cut: `liege-tram-simulator-teaser.mp4` (1920×1080, 30 fps, H.264 High + AAC 256 kbps, 90.0 s),
`liege-tram-simulator-teaser-720p.mp4`, `poster.jpg`. Every image is a real frame of the simulator (index.html,
`high` tier, post-processing on, dynamic resolution off), captured deterministically at exactly 1/30 s per frame
(`window.app.capture`, `src/app/capture.ts`). Nothing is painted over except the title cards.

Music: one original cue generated with ElevenLabs Music (`tools/audio-gen`, job `teaser`, 92.0 s); the film starts
2.0 s into it. Structure measured by `analyze_music.py` (99.4 BPM): quiet intro → **pulse/drop at 17.23** → swell
≈36.0 → step-up 45.57 → **lift 55.63** → **final hit 84.43** → tail. Cuts sit on the beat grid from the drop and are
snapped to detected onsets (`edit.py`, `work/edl.json`).

## Shot list

Times are film seconds. Camera frames (see `shots.ts`): *tram* = relative to the moving nose, *track* = planted at a
fixed arc length of line T1 (main-out), *rig* = one of the simulator's own six cameras.

| # | Time | Shot | Camera | Time of day / weather | On-screen text | Sound |
|---|---|---|---|---|---|---|
| 1 | 0.00–5.63 | Blue hour on the grass track of Boulevard d'Avroy, lens between the rails, the tram's headlights closing in | tram frame, 36→21 m ahead of the nose, 0.45 m high, 32–34 mm-ish fov | 05:03, clear, 21 June, street lamps on | — | park birds, music intro |
| 2 | 5.63–11.47 | The Calatrava vault of Gare des Guillemins, the tram at its stop | track s=203, slow lateral drift | 08:30, clear | *Liège · Line T1 — Gare des Guillemins* | street + platform beds |
| 3 | 11.47–17.23 | Guillemins platform, close: passengers, warning beeps, doors close, departure gong | track s=203, platform height | 08:30, clear | — | door warning (from shot start to door motion 13.23), door mechanism, closed chime, **gong 16.23 = simulation `bell` event** |
| 4 | 17.23–22.03 | **Drop.** Driver's cab: master controller and live displays (speed 0→20 km/h, battery), look rises to the road as the tram pulls out | rig `cab` with keyframed look | 08:30, clear | *In the cab — Real tram physics* (top-left, clear of the instruments) | music |
| 5 | 22.03–26.80 | Tour Paradis (Tour des Finances) in evening light, the tram arriving at Petit Paradis | track s=560, crane down | 17:48, clear | *Liège-Guillemins — Tour Paradis* | street bed |
| 6 | 26.80–31.63 | Roof level beside the pantograph as it rises to the wire where the catenary begins (battery → line at 29.1) | tram frame, roof height | 09:36, clear | *Pantograph up where the wire begins — Battery running where there is no wire* | |
| 7 | 31.63–35.97 | Drone over Boulevard d'Avroy: grass track, overhead wires, park trees | tram frame, 60 m back, 42→54 m up | 11:00, partly cloudy | *OpenStreetMap · Walloon LiDAR — Built from open data — 8,261 buildings · 3,721 trees* | |
| 8 | 35.97–40.77 | Low fly-by on the grass track at 47 km/h | track s=1385, 0.7 m, pans with the tram | 12:30, partly cloudy | — | synthesised whoosh on the pass (38.47) |
| 9 | 40.77–45.57 | Signalised junction (Boulevard d'Avroy, s≈1856): cars and a van wait while the tram crosses | track s=1856, pans with the tram | 14:00, clear | *Traffic · signals · pedestrians — A living city* | street bed, PA chime + **"Prochain arrêt : Charlemagne"** (42.82) |
| 10 | 45.57–50.53 | Charlemagne: doors open, passengers board (close on the platform) | track s=1559, platform height | 16:30, clear | — | door-open chime + mechanism (45.57), platform bed |
| 11 | 50.53–55.63 | Dusk time-lapse (×180): the street lamps come on along the boulevard | tram frame, drone | 22:05→22:20, clear | — | evening park bed |
| 12 | 55.63–60.40 | **Lift.** Night on Boulevard de la Sauvenière: lit windows, lamps, the tram passing the stop | track s=2300, pans with the tram | 23:12, clear | *Night* | night city bed |
| 13 | 60.40–65.23 | Rain at night through the windscreen, wiper sweeping | rig `cab` | 23:00, rain | *Rain* | heavy rain on the roof |
| 14 | 65.23–68.83 | Snow on Boulevard d'Avroy | tram frame, chase-high | 11:00, snow, snow cover 0.85 | *Snow* | |
| 15 | 68.83–72.43 | Autumn colours (day 296) | tram frame, chase-high | 15:30, clear, 23 Oct | *Autumn* | |
| 16 | 72.43–78.43 | Arrival at Place Saint-Lambert (T1 destination display), people waiting on the platform | track s=3130, platform level, long lens (26–30°) | 20:30, clear | *Line T1 · 8 stops · 3.3 km of track — Place Saint-Lambert* | PA chime + **"Terminus : Place Saint-Lambert. Tous les voyageurs descendent."** (73.63), street + crowd beds |
| 17 | 78.43–90.00 | Finale: drone pulls up and back from the tram over the park and the city | tram frame, 5 m → 88 m up | 21:09, partly cloudy | (end card from 84.43) | |
| — | 84.43–90.00 | **End card** on the darkened, softened finale | — | — | Wordmark (T1 badge, LIÈGE / TRAM SIMULATOR), *Drive tram line T1 through Liège, from Gare des Guillemins to Place Saint-Lambert.*, **Play in your browser**; small: *Unofficial fan project — not affiliated with TEC or CAF* / *Map data © OpenStreetMap contributors · Terrain and LiDAR © Service public de Wallonie* | rising whoosh + sub boom (synthesised) on the music's final hit |

Fade from black 0–1 s, fade to black 89.4–90 s. Music ducked −6 dB under both announcements. Mix: linear gain to
−16.0 LUFS + 4×-oversampled look-ahead limiter at −2.0 dBTP (max 3.1 dB reduction), `edit.py`; measured on the final
AAC: −16.1 LUFS integrated, LRA 10.7 LU, true peak −1.7 dBFS.

## Checks (`check.py` → `work/check.json`, `work/contact-sheet.jpg`)

- 1080p: 90.02 s, H.264 High 1920×1080 30 fps yuv420p bt709, 2700 frames, 13.4 Mbps video + AAC 256 kbps, +faststart, 154 MB.
  720p: 90.03 s, 4.9 Mbps, 57 MB.
- Per-frame luma (decoded): no black frames (outside the intended fades), no white frames, no frozen frames, no
  single-frame flashes, no within-shot luma steps > 8 levels.
- Cuts from the drop on: every cut within ±16 ms of a detected music onset. Gong onset measured at 16.26 s in the final
  audio (simulation `bell` event at 16.23 s); drop onset 17.25 s vs cut 17.23 s; end card on the final hit (84.43 s).

## Capture hook

`window.app.capture` (`src/app/capture.ts`, wired in `src/app/game.ts` and `src/app/cameras.ts`): `begin({fps})` stops the
real-time loop and fixes the frame time; `step(n, grab?)` runs whole game frames (simulation, environment, city life,
camera, post chain) and returns the canvas as a data URL read in the same task; `path()` keyframed camera (world / tram
/ track frames, Catmull-Rom + easing, optional sway); `look()` keyframed free look for the rig cameras; `roll()` starts
the shot clock; `events()` simulation events with frame numbers; `end()` back to real time. Audio is not updated while
capturing. Nothing changes when the hook is unused.

## Simulator bugs found (shot around, not fixed)

- **Oncoming trams are never drawn.** `Simulation.restart()` (called by every `startRun`) rebuilds `sim.trams`, but the
  life part's `OtherTrams` (`src/render/world/life/trams.ts`) keeps the SimTram objects of the first build: the moving AI
  trams are invisible, only frozen copies of the initial ones can appear. The planned "oncoming tram passes" shot was
  replaced by the low fly-by (shot 8).
- Minor: right after a `teleport()` onto Boulevard de la Sauvenière the autopilot emitted `signalPassedAtDanger`
  (shot 12, frame 2) — probably the teleport landing inside a protected block; not visible on screen.

## Sources of every claim

| Text | Source in the repository |
|---|---|
| Real tram physics | `src/core/tram/tram.ts` (longitudinal dynamics, traction / brakes, adhesion, interlocks, articulation), fixed 120 Hz step (`src/core/sim/simulation.ts`, `STEP = 1/120`) |
| Battery running where there is no wire / Pantograph up where the wire begins | `node tools/pipeline/validate.ts`: main-out "wired 2004 m [[849,2853]]"; `TramState.powerSource` battery ↔ line; the shot's own events: `pantograph` raise at shot frame 3, `powerSource` change at frame 121 (`work/frames/s06-pantograph/events.json`) |
| Built from open data · OpenStreetMap · Walloon LiDAR | `tools/pipeline` (OSM + SPW data), validate.ts "building heights: lidar 8114"; credits as on the landing page (`src/landing/landing.ts`) |
| 8,261 buildings · 3,721 trees | validate.ts "counts: … buildings 8261 … trees 3721" (run 2026-11-13) |
| A living city · Traffic · signals · pedestrians | `src/core/life` (vehicles, pedestrians, signalised crossings: validate.ts "main-out/road* 11"); visible in shot 9 |
| Night / Rain / Snow / Autumn | `src/app/settings.ts` WEATHERS (… rain, storm, fog, snow), `Environment.setTime` / `setDay`, seasonal foliage in `src/render/world/vegetation` (`frame.env.dayOfYear`) |
| Line T1 · 8 stops · 3.3 km of track | validate.ts "stations 8", "main-out: 3327.5 m" |
| Tour Paradis | landmark "Tour des Finances de Liège" (Q3533637) in `public/data/world.json`, commonly called Tour Paradis |
| Drive tram line T1 … Guillemins to Place Saint-Lambert / Play in your browser | `docs/ARCHITECTURE.md` (segment, browser simulator), `src/brand/brand.ts` subtitle, landing page |
| Unofficial fan project — not affiliated with TEC or CAF; data credits | landing footer (`src/landing/landing.ts`) |

French on screen / in sound stays French: the simulator's own announcements (ElevenLabs voice "Audrey", files in
`public/assets/audio/announcements/`; STT check: "prochain arrêt, Charlemagne." and "Terminus, Place Saint-Lambert, tous
les voyageurs descendent."), station signage and cab displays.

## Reproduce

```
node --env-file=.env tools/audio-gen/generate.ts --only=teaser       # once (cached); copy the raw to work/music-raw.mp3
python3 -I marketing/teaser/analyze_music.py                          # beat grid, onsets, hits → work/music-analysis.*
node marketing/teaser/capture.ts <shot-id> --stills=0,90,175          # rehearse a shot (a few stills + state probe)
node marketing/teaser/capture.ts <shot-id>                            # capture it (work/frames/<shot>/ + events.json)
node marketing/teaser/render-cards.ts                                 # title cards → work/cards/*.png
python3 -I marketing/teaser/edit.py [audio] [video] [web] [poster]    # mix, edit, encode
python3 -I marketing/teaser/check.py                                  # objective checks → work/check.json, contact sheet
```
All browser steps use the shared dev server on :5173, one headless Chromium at a time.
