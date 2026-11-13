# Liège Tram Simulator — 90-second teaser (v2)

Final cut: `liege-tram-simulator-teaser.mp4` (1920×1080, 30 fps, H.264 High + AAC 256 kbps, 90.0 s),
`liege-tram-simulator-teaser-720p.mp4`, `poster.jpg`. v1 is kept for comparison in `work/v1/`. Every image is a real
frame of the simulator (index.html, `high` tier, post-processing on, dynamic resolution off), captured deterministically
at exactly 1/30 s per frame (`window.app.capture`, `src/app/capture.ts`). The three gameplay shots are page captures:
the cab exactly as the player sees it, with the game's own DOM HUD in its normal driving ("Conduite") state.

Music: the same ElevenLabs cue as v1 (no new generation), edited: the film starts 2.0 s in; 8 beats of the ambient intro
are removed (equal-power crossfade at film 6.0) and 8 steady beats of the build are played twice (beat-aligned splice at
film 47.99, mid-section; spectral continuity across it equal to within the section). Structure on the film timeline:
quiet intro → **pulse/drop 12.40** → swell ≈31.3 → step-up 40.75 → **lift 55.63** → **final hit 84.43** → tail. Cuts sit
on the analysed beat grid (mapped through the splices) and are refined to onsets.

Sound: the simulator's own audio for ten shots (traction, rolling, rail joints, brakes, doors, chimes, departure bell,
pantograph, wipers, rain on the roof, its ambience beds), rendered offline and frame-synced: the capture hook records
each stepped frame's audio inputs and events, `render-audio.ts` replays them into the real engine (`src/audio`) on an
OfflineAudioContext. Each stem is set to a per-shot loudness target under the music (−22…−28 LUFS).

## Shot list

| # | Time | Shot | Camera | Time / weather | On-screen text | Sound |
|---|---|---|---|---|---|---|
| 1 | 0.00–5.50 | Blue hour on the Avroy grass track, lens between the rails, headlights closing in | tram frame, 36→21 m ahead, 0.45 m | 05:03, clear | — | simulator sound (approach), park birds, music intro |
| 2 | 5.50–12.40 | Guillemins platform, close: passengers, warning beeps, doors close, departure gong | track s=203, platform height | 08:30, clear | — | door warning → mechanism (6.4), closed chime, **gong 11.40 = simulation `bell` event** |
| 3 | 12.40–18.70 | **Drop. Gameplay:** the cab as the player sees it, game HUD (limit 25, traction gauge, next stop Petit Paradis + distance + schedule, clock/weather chip, "Fermeture des portes" toast); the tram pulls out of Guillemins (0→20 km/h) | rig `cab`, default view, page capture | 08:30, clear | *In the cab — Real tram physics* (top-left) | simulator sound: departure bell, traction |
| 4 | 18.70–23.50 | Roof level: the pantograph rises where the wire begins (battery → line) | tram frame | 09:36, clear | *Battery running where there is no wire* | simulator sound |
| 5 | 23.50–27.70 | **Gameplay:** 47 km/h on Boulevard d'Avroy, an oncoming tram crosses | rig `cab`, HUD | 12:30, partly cloudy | — | simulator sound |
| 6 | 27.70–31.30 | The one aerial: Boulevard d'Avroy, grass track, wires, park | tram frame, drone | 11:00, partly cloudy | *Built from open data — 8,261 buildings · 3,721 trees* | street bed |
| 7 | 31.30–36.17 | Low fly-by on the grass track | track s=1385, 0.7 m | 12:30, partly cloudy | — | simulator pass-by + light synth whoosh |
| 8 | 36.17–40.73 | Signalised junction from the pavement: a pedestrian crosses, cars with drivers, the tram crosses | track s=1856 | 14:00, clear | *A living city* | simulator sound; PA chime + **"Prochain arrêt : Charlemagne"** (38.33) |
| 9 | 40.73–47.03 | **Gameplay:** braking onto the Charlemagne marker: "À l'arrêt, sur le repère", "Arrêt précis" score toast, doors released | rig `cab`, HUD | 16:30, clear | — | simulator sound: brakes, door release chime |
| 10 | 47.03–50.70 | Charlemagne platform, close: doors open, passengers board | track s=1559 | 16:30, clear | — | simulator sound: doors |
| 11 | 50.70–55.63 | Dusk at Pont d'Avroy, street level, time-lapse ×180: the lamps come on | track s=2030 | 22:05→22:20, clear | — | night city bed |
| 12 | 55.63–60.27 | **Lift. Landmarks:** the Calatrava vault, tram at its stop | track s=203, lateral drift | 08:30, clear | *Santiago Calatrava's station — Gare des Guillemins* | street bed |
| 13 | 60.27–65.17 | Tour Paradis, crane up from the tram arriving at Petit Paradis | track s=560 → tower | 17:48, clear | *Liège landmarks — Tour Paradis* | street bed |
| 14 | 65.17–70.03 | Opéra Royal de Wallonie, morning light on the portico, push-in | world | 10:00, clear | *Liège landmarks — Opéra Royal de Wallonie* | street bed |
| 15 | 70.03–74.83 | Place Saint-Lambert: the tram arrives at the terminus, people waiting | track s=3130, long lens | 20:30, clear | *Line T1 · 8 stops · 3.3 km of track — Place Saint-Lambert* | simulator sound; PA chime + **"Terminus : Place Saint-Lambert. Tous les voyageurs descendent."** (70.93) |
| 16 | 74.83–77.23 | Night on Boulevard de la Sauvenière | track s=2300 | 23:12, clear | *Night* | night city bed |
| 17 | 77.23–79.63 | Rain at night through the windscreen, wiper | rig `cab` | 23:00, rain | *Rain* | simulator sound: rain on the roof, wipers |
| 18 | 79.63–82.03 | Snow at the Opéra stop, the tram pulls in | track s=2822, eye level | 11:00, snow | *Snow* | platform bed |
| 19 | 82.03–84.43 | Autumn colours on Boulevard d'Avroy (day 296) | tram frame, chase-high | 15:30, clear | *Autumn* | park bed |
| 20 | 84.43–90.00 | **End card** on Guillemins at sunset, slow pull-back (darkened, softened) | track s=203 | 21:15, partly cloudy | Wordmark, *Drive tram line T1 through Liège, from Gare des Guillemins to Place Saint-Lambert.*, **Play in your browser**; small: *Unofficial fan project — not affiliated with TEC or CAF* / data credits | rising whoosh + sub boom on the final hit |

Fade from black 0–1 s, fade to black 89.4–90 s. Music ducked −6 dB under both announcements. Mix: linear gain to
−16.0 LUFS + 4×-oversampled look-ahead limiter at −2.0 dBTP; measured on the final AAC: −16.1 LUFS, LRA 9.5 LU, true
peak −1.7 dBFS.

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
| Santiago Calatrava's station | landing page (`src/landing/landing.ts`: « la gare de Calatrava », « la voûte de Calatrava ») |
| Tour Paradis | landmark "Tour des Finances de Liège" (Q3533637) in `public/data/world.json`, commonly called Tour Paradis |
| Drive tram line T1 … Guillemins to Place Saint-Lambert / Play in your browser | `docs/ARCHITECTURE.md` (segment, browser simulator), `src/brand/brand.ts` subtitle, landing page |
| Unofficial fan project — not affiliated with TEC or CAF; data credits | landing footer (`src/landing/landing.ts`) |

French on screen / in sound stays French: the simulator's own announcements (ElevenLabs voice "Audrey", files in
`public/assets/audio/announcements/`; STT check: "prochain arrêt, Charlemagne." and "Terminus, Place Saint-Lambert, tous
les voyageurs descendent."), station signage and cab displays.

## Checks (`check.py` → `work/check.json`, `work/contact-sheet.jpg`)

- 1080p: 90.02 s, H.264 High 1920×1080 30 fps yuv420p bt709, 2700 frames, 13.3 Mbps video + AAC 257 kbps, +faststart,
  153 MB. 720p: 90.03 s, 4.9 Mbps, 55 MB.
- Per-frame luma: no black, white or flashing frames, no within-shot steps > 8 levels; the only near-static frames are in
  the end-card hold / fade-out. (A first v2 pass caught 16 black frames: the junction camera stood in a lane where a
  stopped vehicle swallowed the lens; it now stands on the pavement.)
- Cuts on the analysed beat grid; drop / lift / hit cuts within 10 ms of their onsets. Gong onset in the final audio
  11.42 s vs the simulation's bell event at 11.40 s; drop onset 12.42 s vs cut 12.40 s.
- Music splices: no level step or sample discontinuity; spectral correlation across splice 2 = 0.825 (0.821 within the
  section).

## Capture hook

`window.app.capture` (`src/app/capture.ts`, wired in `src/app/game.ts` and `src/app/cameras.ts`): `begin({fps})` stops the
real-time loop and fixes the frame time; `step(n, grab?)` runs whole game frames and can return the canvas as a data URL;
`path()` keyframed camera (world / tram / track frames); `look()` keyframed free look for the rig cameras; `roll()` starts
the shot clock; `events()` simulation events with frame numbers; `hudMode('drive')` presents the HUD as in manual driving
while the autopilot drives (v2 gameplay shots); `recordAudio()` / `audioFrames()` record each rolled frame's audio inputs
for the offline sound render; `end()` back to real time. The live audio graph is not run while capturing. Nothing changes
when the hook is unused. Page-side for HUD shots (`shots.ts` `T.hudPrep`): coaching hints and camera notices hidden, the
page's long timers (toasts) and CSS animations driven by the frame clock so they last as long on film as in the game.

## Findings in the simulator

- Fixed upstream before v2: oncoming trams were not drawn after `sim.restart()` (v1 report). Verified fixed: shot 5 shows
  the meet.
- The crowd's clothing does not follow the weather (a man in a T-shirt on the snowy Opéra platform, shot 18).
- The Palais des Princes-Évêques model does not hold up close (flat dark block, scattered lit windows in daylight): left
  out of the landmarks passage.
- The HUD's stop message reads "À l'arrêt — 0,1 m avant le repère" on this arrival (the autopilot stops 6 cm short; "sur
  le repère" is shown below 5 cm); the score toast says "Arrêt précis".

## Reproduce

```
node --env-file=.env tools/audio-gen/generate.ts --only=teaser       # once (cached); copy the raw to work/music-raw.mp3
python3 -I marketing/teaser/analyze_music.py                          # beat grid, onsets, hits → work/music-analysis.*
node marketing/teaser/capture.ts <shot-id> --stills=0,90,175          # rehearse a shot (a few stills + state probe)
node marketing/teaser/capture.ts <shot-id>                            # capture it (work/frames/<shot>/ + events.json [+ audio.json])
node marketing/teaser/render-audio.ts <shot-id> ...                   # the simulator's own sound for shots with audio: true
node marketing/teaser/render-cards.ts                                 # title cards → work/cards/*.png
python3 -I marketing/teaser/edit.py [audio] [video] [web] [poster]    # mix, edit, encode
python3 -I marketing/teaser/check.py                                  # objective checks → work/check.json, contact sheet
```
All browser steps use the shared dev server on :5173, one headless Chromium at a time.
